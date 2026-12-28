// Package creative 管理创作批次、冻结的参考版本与成套候选。
package creative

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"strings"
	"tapams/server/internal/db"
	"tapams/server/internal/identity"
)

var Invalid = errors.New("创作参数或参考印花无效")
var ErrExtractionInProgress = errors.New("当前商品已有抠图任务进行中")
var ErrExtractionAlreadySucceeded = errors.New("当前商品已有成功抠取印花记录")

type Settings struct {
	Key            uuid.UUID   `json:"request_key"`
	Mode           string      `json:"mode"`
	Model          string      `json:"model"`
	Versions       []uuid.UUID `json:"versions"`
	Reference      []uuid.UUID `json:"reference"`
	Prompt         string      `json:"prompt"`
	Negative       string      `json:"negative"`
	Style          string      `json:"style"`
	Count          int         `json:"count"`
	Width          int         `json:"width"`
	Height         int         `json:"height"`
	Strength       int         `json:"strength"`
	Seed           int64       `json:"seed"`
	Transparent    bool        `json:"transparent"`
	ProductID      string      `json:"product_id,omitempty"`
	AllowDuplicate bool        `json:"allow_duplicate,omitempty"`
	SystemPrompt   string      `json:"system_prompt,omitempty"`
}

// ExtractionPanel 描述一张独立抠图参考图及其正面/背面。
// 原图框仅用于校对和追溯；贴图仍使用模板可印区。
type ExtractionPanel struct {
	Region *db.PrintRegion
	Asset  uuid.UUID
	Side   string
}

func (s Settings) valid() bool {
	if s.Key == uuid.Nil || (s.Model != "gpt-image-2" && s.Model != "gpt-image-2.5-sunburst") || s.Strength < 0 || s.Strength > 100 || s.Seed < 0 || s.Seed > 2147483647 || s.Count < 1 || s.Count > 10 || len(s.Prompt) > 6000 || len(s.SystemPrompt) > 6000 || len(s.Negative) > 3000 || len(s.Style) > 120 {
		return false
	}
	long := 1536
	if !(s.Width == 1024 && (s.Height == 1024 || s.Height == long) || s.Width == long && s.Height == 1024) {
		return false
	}
	n := len(s.Versions)
	if len(s.Reference) > 2 || (len(s.Reference) > 0 && n > 0) || n > 20 {
		return false
	}
	if len(s.Reference) > 0 {
		n = 1
	}
	switch s.Mode {
	case "free":
		return strings.TrimSpace(s.Prompt) != "" && n <= 1
	case "trial":
		return n == 1 && s.Count == 1
	case "variation":
		return n >= 1 && s.Count >= 5
	case "extract":
		// AI 抠图是独立入口：输入素材在 CreativeInput 中，不能混用印花裂变的参考版本。
		return n == 0 && len(s.Reference) == 0 && s.Count == 1 && strings.TrimSpace(s.Prompt) != ""
	}
	return false
}
func pg(id uuid.UUID) pgtype.UUID { return pgtype.UUID{Bytes: id, Valid: true} }
func Refresh(ctx context.Context, q *db.Queries, org, batch uuid.UUID) error {
	if err := q.LockRuntime(ctx, org.String()); err != nil {
		return err
	}
	_, err := q.RefreshBatch(ctx, db.RefreshBatchParams{OrgID: pg(org), ID: pg(batch)})
	return err
}
func Create(ctx context.Context, sc *identity.Scope, s Settings) (uuid.UUID, error) {
	return create(ctx, sc, s, "studio:"+s.Key.String())
}

func create(ctx context.Context, sc *identity.Scope, s Settings, requestKey string) (uuid.UUID, error) {
	if !s.valid() {
		return uuid.Nil, Invalid
	}
	org, q := sc.OrganizationID(), sc.Queries()
	if s.Mode == "variation" && strings.TrimSpace(s.SystemPrompt) == "" {
		if prompts, err := q.GetCreativePromptSettings(ctx, pg(org)); err == nil {
			s.SystemPrompt = prompts.VariationPrompt
		} else if !errors.Is(err, pgx.ErrNoRows) {
			return uuid.Nil, err
		} else {
			s.SystemPrompt = DefaultVariationPrompt
		}
	}
	var inputs []db.CreativeInput
	seen := map[uuid.UUID]bool{}
	for _, id := range s.Versions {
		if seen[id] {
			return uuid.Nil, Invalid
		}
		seen[id] = true
		r, err := q.CreativeReference(ctx, org, id)
		if err != nil || !complete(r.Mode, r.Faces) {
			return uuid.Nil, Invalid
		}
		// 裂变任务的展示标题属于任务语义，不应沿用参考印花的来源名称。
		// 否则从 AI 抠图印花发起裂变时，任务中心会误显示为“AI 抠图”。
		if s.Mode == "variation" {
			r.Label = "印花裂变"
		}
		inputs = append(inputs, r)
	}
	if s.Mode == "variation" {
		// 正反面保持同一 pair_group_id，但分别创建步骤。算舟图片编辑接口对
		// 一个步骤连续提交正反两张图的回执不稳定；单面步骤可以独立重试，
		// 采纳时仍通过 pair_group_id 和 slot 还原为同一套裂变结果。
		inputs = bindPairedVariationGroups(inputs)
	}
	if len(inputs) == 0 {
		ref := db.CreativeInput{Label: "自由创作", Mode: "front", Faces: []db.CreativeFace{}}
		for i, id := range s.Reference {
			a, err := q.GetAsset(ctx, db.GetAssetParams{OrgID: pg(org), ID: pg(id)})
			if err != nil || a.State != "ready" || a.Kind != "print_art" || seen[id] {
				return uuid.Nil, Invalid
			}
			seen[id] = true
			ref.Label = "创作参考"
			if i == 1 {
				ref.Mode = "pair"
			}
			ref.Faces = append(ref.Faces, db.CreativeFace{Side: []string{"front", "back"}[i], Asset: id})
		}
		inputs = append(inputs, ref)
	}
	slots := variationSlots(inputs, s.Count, s.Mode == "variation")
	raw, err := json.Marshal(s)
	if err != nil {
		return uuid.Nil, err
	}
	digest := sha256.Sum256(raw)
	id := uuid.New()
	saved, err := q.CreateCreative(ctx, org, sc.Account().Member, id, requestKey, digest[:], raw, slots)
	if err != nil || saved != id {
		return saved, err
	}
	info, _ := json.Marshal(map[string]string{"model": s.Model})
	return id, sc.Audit(ctx, "generation.create", "batch", id, info)
}

// 先按同源关联筛选本次实际选择的成员，允许多个同面的独立部位。
func bindPairedVariationGroups(inputs []db.CreativeInput) []db.CreativeInput {
	if len(inputs) < 2 {
		return inputs
	}
	groups := make(map[string][]int)
	for index, input := range inputs {
		if input.Mode != "front" && input.Mode != "back" || len(input.Faces) != 1 {
			continue
		}
		if group := creativePairGroup(input); group != "" {
			groups[group] = append(groups[group], index)
		}
	}
	for group, indexes := range groups {
		if len(indexes) < 2 {
			continue
		}
		groupID, err := uuid.Parse(group)
		if err != nil {
			continue
		}
		for _, index := range indexes {
			inputs[index].PairGroupID = &groupID
		}
	}
	return inputs
}

func creativePairGroup(input db.CreativeInput) string {
	if input.PairGroupID != nil && *input.PairGroupID != uuid.Nil {
		return input.PairGroupID.String()
	}
	if len(input.Faces) == 1 && input.Faces[0].Region != nil {
		if id := input.Faces[0].Region.Group; id != nil && *id != uuid.Nil {
			return id.String()
		}
		return "" // 已显式解除关联的印花不能再按来源回连。
	}
	if len(input.Faces) != 1 || len(input.Faces[0].Quality) == 0 {
		return ""
	}
	var quality map[string]any
	if json.Unmarshal(input.Faces[0].Quality, &quality) != nil {
		return ""
	}
	for _, key := range []string{"pair_group_id"} {
		if value, ok := quality[key].(string); ok {
			if parsed, err := uuid.Parse(value); err == nil {
				return parsed.String()
			}
		}
	}
	return ""
}

// 关联在付费请求入队前确定。每次调用都新建映射，完成顺序、审核、重试均不参与配组。
func variationSlots(inputs []db.CreativeInput, count int, variation bool) []db.CreativeInput {
	type key struct {
		source uuid.UUID
		number int
	}
	groups := make(map[key]uuid.UUID)
	slots := make([]db.CreativeInput, 0, len(inputs)*count)
	for _, r := range inputs {
		original := r.PairGroupID
		for i := 1; i <= count; i++ {
			r.Slot = i
			if variation {
				r.VariantNo = i
				r.Faces = append([]db.CreativeFace(nil), r.Faces...)
				if original != nil {
					k := key{*original, i}
					id, exists := groups[k]
					if !exists {
						id = uuid.New()
						groups[k] = id
					}
					r.PairGroupID = &id
				}
				for n, f := range r.Faces {
					if f.Region != nil {
						r.Faces[n].Region = &db.PrintRegion{Part: f.Region.Part, Group: r.PairGroupID, Position: f.Region.Position}
					}
					// 避免把源组的旧配对键和生产快照带进新一轮裂变。
					r.Faces[n].Quality = nil
				}
			}
			slots = append(slots, r)
		}
	}
	return slots
}

// CreateExtraction 创建独立的 AI 抠图批次。它与创作中心共用同一队列、凭据和
// Suanzhou 请求实现，但不会进入自由生图/印花裂变的参数校验或业务分支。
func CreateExtraction(ctx context.Context, sc *identity.Scope, source, asset uuid.UUID, productID string, allowDuplicate bool) (uuid.UUID, error) {
	if source == uuid.Nil || asset == uuid.Nil || strings.TrimSpace(productID) == "" {
		return uuid.Nil, Invalid
	}
	org := sc.OrganizationID()
	refImage, err := sc.Queries().FindPrimarySourceImageID(ctx, db.FindPrimarySourceImageIDParams{OrgID: pg(org), SourceID: pg(source)})
	if err != nil {
		return uuid.Nil, Invalid
	}
	return CreateExtractionBatch(ctx, sc, source, uuid.UUID(refImage.Bytes), productID, allowDuplicate, []ExtractionPanel{{Asset: asset, Side: "front"}})
}

// CreateExtractionBatch 为同一张来源图片创建一个抠图批次。正反面拼图会在同一批次
// 中创建两个独立步骤，状态中心可以分别展示，同时只做一次商品级的处理中/成功校验。
func CreateExtractionBatch(ctx context.Context, sc *identity.Scope, source, refImageID uuid.UUID, productID string, allowDuplicate bool, panels []ExtractionPanel) (uuid.UUID, error) {
	if source == uuid.Nil || refImageID == uuid.Nil || strings.TrimSpace(productID) == "" || len(panels) < 1 || len(panels) > len(db.PrintParts) {
		return uuid.Nil, Invalid
	}
	org, member := sc.OrganizationID(), sc.Account().Member
	active, succeeded, err := sc.Queries().CreativeExtractionStatus(ctx, org, productID)
	if err != nil {
		return uuid.Nil, err
	}
	if active {
		return uuid.Nil, ErrExtractionInProgress
	}
	if succeeded && !allowDuplicate {
		return uuid.Nil, ErrExtractionAlreadySucceeded
	}
	settings := Settings{
		Key: uuid.New(), ProductID: productID, Mode: "extract", Model: "gpt-image-2", Count: 1,
		Width: 1024, Height: 1024, Strength: 0, Transparent: true,
		Prompt: DefaultExtractionPrompt,
	}
	if prompts, e := sc.Queries().GetCreativePromptSettings(ctx, pg(org)); e == nil {
		settings.Prompt = prompts.CutoutPrompt
	} else if !errors.Is(e, pgx.ErrNoRows) {
		return uuid.Nil, e
	}
	raw, err := json.Marshal(settings)
	if err != nil {
		return uuid.Nil, err
	}
	digest := sha256.Sum256(raw)
	id := uuid.New()
	inputs := make([]db.CreativeInput, 0, len(panels))
	for i, panel := range panels {
		if panel.Asset == uuid.Nil || (panel.Side != "front" && panel.Side != "back") {
			return uuid.Nil, Invalid
		}
		inputs = append(inputs, db.CreativeInput{
			Label: "AI 抠图", Slot: i + 1, PairGroupID: &id,
			Mode:  panel.Side,
			Faces: []db.CreativeFace{{Side: panel.Side, Asset: panel.Asset, Reference: &refImageID, Region: panel.Region}},
		})
	}
	// 使用源素材做幂等键，重复点击不会重复创建任务。
	key := "studio:extract:" + source.String() + ":" + uuid.New().String()
	created, err := sc.Queries().CreateCreative(ctx, org, member, id, key, digest[:], raw, inputs)
	if err != nil {
		return uuid.Nil, err
	}
	return created, sc.Audit(ctx, "source.extract_ai", "source", source, []byte(`{"mode":"ai"}`))
}

// CreateExtractionPreparation 只登记抠图任务，前置图片分析由后台队列异步完成。
func CreateExtractionPreparation(ctx context.Context, sc *identity.Scope, source, refImageID, asset uuid.UUID, productID, label string, allowDuplicate bool) (uuid.UUID, error) {
	return prepareExtraction(ctx, sc, source, refImageID, asset, productID, label, allowDuplicate, 0)
}

func CreateManualExtraction(ctx context.Context, sc *identity.Scope, source, image, asset uuid.UUID, name string, repeat bool, variations int) (uuid.UUID, error) {
	return prepareExtraction(ctx, sc, source, image, asset, "manual:"+source.String(), name, repeat, variations)
}

func prepareExtraction(ctx context.Context, sc *identity.Scope, source, refImageID, asset uuid.UUID, productID, label string, allowDuplicate bool, variations int) (uuid.UUID, error) {
	if source == uuid.Nil || refImageID == uuid.Nil || asset == uuid.Nil || strings.TrimSpace(productID) == "" {
		return uuid.Nil, Invalid
	}
	org, member := sc.OrganizationID(), sc.Account().Member
	active, succeeded, err := sc.Queries().CreativeExtractionStatus(ctx, org, productID)
	if err != nil {
		return uuid.Nil, err
	}
	if active {
		return uuid.Nil, ErrExtractionInProgress
	}
	if succeeded && !allowDuplicate {
		return uuid.Nil, ErrExtractionAlreadySucceeded
	}
	settings := Settings{
		Key: uuid.New(), ProductID: productID, AllowDuplicate: allowDuplicate,
		Mode: "extract", Model: "gpt-image-2", Count: 1, Width: 1024, Height: 1024,
		Strength: 0, Transparent: true, Prompt: DefaultExtractionPrompt,
	}
	if prompts, e := sc.Queries().GetCreativePromptSettings(ctx, pg(org)); e == nil {
		settings.Prompt = prompts.CutoutPrompt
	} else if !errors.Is(e, pgx.ErrNoRows) {
		return uuid.Nil, e
	}
	// 只有自主上传入口能写入后续裂变数量，普通创作请求不能指定此字段。
	raw, err := json.Marshal(struct {
		Settings
		Variations int `json:"manual_variations,omitempty"`
	}{settings, variations})
	if err != nil {
		return uuid.Nil, err
	}
	digest := sha256.Sum256(raw)
	input := db.CreativeInput{
		Source: &source, Label: "AI 抠图 · " + strings.TrimSpace(label), Mode: "analysis",
		Faces: []db.CreativeFace{{Side: "front", Asset: asset, Reference: &refImageID}},
	}
	id := uuid.New()
	key := "studio:extract:" + source.String() + ":" + uuid.New().String()
	created, err := sc.Queries().CreateExtractionPreparation(ctx, org, member, id, key, digest[:], raw, input)
	if err != nil {
		return uuid.Nil, err
	}
	return created, sc.Audit(ctx, "source.extract_ai", "source", source, []byte(`{"mode":"queued"}`))
}
func complete(mode string, faces []db.CreativeFace) bool {
	if mode == "pair" {
		return len(faces) == 2 && ((faces[0].Side == "front" && faces[1].Side == "back") || (faces[1].Side == "front" && faces[0].Side == "back"))
	}
	return len(faces) == 1 && faces[0].Side == mode && (mode == "front" || mode == "back")
}

package sourcing

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"tapams/server/internal/creative"
	"tapams/server/internal/db"
	"tapams/server/internal/identity"
)

var ErrConflict = errors.New("素材已变更")
var ErrMissing = errors.New("素材不存在")

func id(v uuid.UUID) pgtype.UUID { return pgtype.UUID{Bytes: v, Valid: v != uuid.Nil} }
func category(v string) bool     { return v == "print" || v == "garment" }
func route(v string) string {
	if v == "print" {
		return "direct"
	}
	return "extract"
}

type Prediction struct {
	Name       string `json:"name"`
	Auto       string `json:"auto_category"`
	Confidence int    `json:"confidence"`
}
type Upload struct {
	Prediction
	Asset uuid.UUID `json:"asset_id"`
	Group uuid.UUID `json:"group_id"`
}
type Ref struct {
	ID       uuid.UUID `json:"id"`
	Revision int32     `json:"revision"`
}
type Correction struct {
	Items    []Ref  `json:"items"`
	Category string `json:"category"`
}
type Confirmation struct {
	Items    []Ref  `json:"items"`
	Mode     string `json:"face_mode"`
	Generate bool   `json:"generate"`
	Count    int32  `json:"count"`
}
type Result struct {
	Changed int64 `json:"changed"`
}
type Item struct {
	Ref
	Prediction
	Batch       pgtype.UUID        `json:"batch_id"`
	Channel     string             `json:"channel"`
	Asset       pgtype.UUID        `json:"asset_id"`
	Hash        string             `json:"sha256"`
	Size        int64              `json:"size_bytes"`
	Width       int32              `json:"width"`
	Height      int32              `json:"height"`
	Captured    pgtype.Timestamptz `json:"captured_at"`
	Category    string             `json:"category"`
	Intents     json.RawMessage    `json:"intents"`
	UploadedBy  string             `json:"uploaded_by,omitempty"`
	CorrectedBy string             `json:"corrected_by,omitempty"`
}
type Page struct {
	Items []Item `json:"items"`
	Next  string `json:"next_cursor,omitempty"`
}
type Receipt struct {
	Item      Item `json:"item"`
	Duplicate bool `json:"duplicate"`
}

// ExtractAI 为已登记的衣服素材创建独立 AI 抠图任务。任务复用创作队列，完成后
// 由客户端调用生成任务的 adopt 接口，将透明印花登记到印花库。
func ExtractAI(ctx context.Context, sc *identity.Scope, ref Ref) (uuid.UUID, error) {
	if ref.ID == uuid.Nil || ref.Revision < 1 {
		return uuid.Nil, identity.ErrInput
	}
	page, err := Find(ctx, sc, Filter{Target: ref.ID, Limit: 1})
	if err != nil || len(page.Items) != 1 {
		if err == nil {
			err = ErrMissing
		}
		return uuid.Nil, err
	}
	item := page.Items[0]
	if item.Revision != ref.Revision {
		return uuid.Nil, ErrConflict
	}
	if item.Category != "garment" {
		return uuid.Nil, identity.ErrInput
	}
	// 本地素材没有 EchoTik 商品 ID，使用来源 ID 作为稳定标识；重复成功允许再次抠取，处理中仍由创作服务拦截。
	return creative.CreateExtraction(ctx, sc, ref.ID, uuid.UUID(item.Asset.Bytes), ref.ID.String(), true)
}

type Filter struct {
	Target                             uuid.UUID
	Category, Hash, Cursor, Batch, Day string
	Limit                              int32
}

func Find(ctx context.Context, sc *identity.Scope, f Filter) (Page, error) {
	target, kind, hash, cursor, limit := f.Target, f.Category, f.Hash, f.Cursor, f.Limit
	page := Page{Items: []Item{}}
	if (kind != "" && !category(kind)) || limit < 1 || limit > 100 {
		return page, identity.ErrInput
	}
	key := ""
	if hash != "" {
		if _, err := hex.DecodeString(hash); err != nil || len(hash) != 64 {
			return page, identity.ErrInput
		}
		key = "upload:" + strings.ToLower(hash)
	}
	var batch pgtype.UUID
	var start, end pgtype.Timestamptz
	if f.Batch != "" {
		b, err := uuid.Parse(f.Batch)
		if err != nil || b == uuid.Nil {
			return page, identity.ErrInput
		}
		batch = id(b)
	}
	if f.Day != "" {
		t, err := time.ParseInLocation(time.DateOnly, f.Day, time.FixedZone("UTC+8", 8*3600))
		if err != nil {
			return page, identity.ErrInput
		}
		start = pgtype.Timestamptz{Time: t, Valid: true}
		end = pgtype.Timestamptz{Time: t.AddDate(0, 0, 1), Valid: true}
	}
	filter := "sources:" + kind + ":" + hash + ":" + f.Batch + ":" + f.Day
	at, before, err := sc.ReadTaskCursor(filter, cursor)
	if err != nil {
		return page, err
	}
	rows, err := sc.Queries().FindSources(ctx, db.FindSourcesParams{
		OrgID: id(sc.OrganizationID()), SourceID: id(target), SourceKey: key, Category: kind,
		BatchID: batch, DayStart: start, DayEnd: end,
		BeforeAt: pgtype.Timestamptz{Time: at, Valid: !at.IsZero()}, BeforeID: id(before), PageSize: limit + 1,
	})
	if err != nil {
		return page, err
	}
	for _, r := range rows {
		if len(page.Items) == int(limit) {
			last := page.Items[len(page.Items)-1]
			page.Next = sc.TaskCursor(filter, last.Captured.Time, last.ID)
			break
		}
		item := Item{Ref: Ref{r.ID.Bytes, r.Revision}, Batch: r.BatchID, Category: r.Category, Asset: r.AssetID,
			Hash: hex.EncodeToString(r.Sha256), Width: r.WidthPx.Int32, Height: r.HeightPx.Int32, Size: r.SizeBytes.Int64,
			Captured: r.CapturedAt, Channel: r.Channel, Intents: r.Intents,
			UploadedBy: r.UploadedBy, CorrectedBy: r.CorrectedBy}
		if err := json.Unmarshal(r.Metadata, &item.Prediction); err != nil {
			return page, err
		}
		page.Items = append(page.Items, item)
	}
	if target != uuid.Nil && len(page.Items) == 0 {
		return page, ErrMissing
	}
	return page, nil
}

func Create(ctx context.Context, sc *identity.Scope, in Upload) (Receipt, error) {
	var out Receipt
	in.Name = strings.TrimSpace(in.Name)
	if in.Asset == uuid.Nil || in.Group == uuid.Nil || !category(in.Auto) || in.Confidence < 50 || in.Confidence > 100 ||
		in.Name == "" || utf8.RuneCountInString(in.Name) > 255 || strings.ContainsAny(in.Name, "/\\:") || strings.IndexFunc(in.Name, unicode.IsControl) >= 0 {
		return out, identity.ErrInput
	}
	q, org := sc.Queries(), id(sc.OrganizationID())
	asset, err := q.GetAsset(ctx, db.GetAssetParams{OrgID: org, ID: id(in.Asset)})
	if errors.Is(err, pgx.ErrNoRows) {
		return out, ErrMissing
	}
	if err != nil {
		return out, err
	}
	if asset.Kind != "source" || asset.State != "ready" || !strings.HasPrefix(asset.MimeType.String, "image/") {
		return out, ErrConflict
	}
	hash := hex.EncodeToString(asset.Sha256)
	existing, err := Find(ctx, sc, Filter{Hash: hash, Limit: 1})
	if err != nil {
		return out, err
	}
	if len(existing.Items) > 0 {
		return Receipt{existing.Items[0], true}, nil
	}
	key := "upload:" + sc.Account().Member.String() + ":" + in.Group.String()
	digest := sha256.Sum256([]byte(key))
	err = q.SourceBatch(ctx, db.SourceBatchParams{ID: id(uuid.New()), OrgID: org, RequestKey: key, RequestHash: digest[:], CreatedBy: id(sc.Account().Member)})
	if err != nil {
		return out, err
	}
	source := uuid.New()
	meta, _ := json.Marshal(in.Prediction)
	n, err := q.InsertSource(ctx, db.InsertSourceParams{ID: id(source), OrgID: org, RequestKey: key,
		SourceKey: "upload:" + hash, Category: in.Auto, Route: route(in.Auto), Metadata: meta})
	if err != nil {
		return out, err
	}
	if n > 0 {
		err = q.InsertSourceImage(ctx, db.InsertSourceImageParams{ID: id(uuid.New()), OrgID: org, SourceID: id(source), AssetID: asset.ID})
		if err != nil {
			return out, err
		}
		if err = sc.Audit(ctx, "source.upload", "source", source, []byte("{}")); err != nil {
			return out, err
		}
	}
	page, err := Find(ctx, sc, Filter{Hash: hash, Limit: 1})
	if err != nil {
		return out, err
	}
	if len(page.Items) == 0 {
		return out, ErrConflict
	}
	return Receipt{page.Items[0], n == 0}, nil
}

// 按固定顺序锁行，按用户选择顺序确定正背；任意版本冲突则整批回滚。
func locked(ctx context.Context, sc *identity.Scope, refs []Ref) (map[uuid.UUID]string, error) {
	if len(refs) < 1 || len(refs) > 100 {
		return nil, identity.ErrInput
	}
	ids := make([]pgtype.UUID, 0, len(refs))
	versions := map[uuid.UUID]int32{}
	for _, r := range refs {
		if r.ID == uuid.Nil || r.Revision < 1 || versions[r.ID] != 0 {
			return nil, identity.ErrInput
		}
		versions[r.ID] = r.Revision
		ids = append(ids, id(r.ID))
	}
	rows, err := sc.Queries().LockSources(ctx, db.LockSourcesParams{OrgID: id(sc.OrganizationID()), Ids: ids})
	if err != nil {
		return nil, err
	}
	if len(rows) != len(refs) {
		return nil, ErrMissing
	}
	kinds := map[uuid.UUID]string{}
	for _, r := range rows {
		if versions[r.ID.Bytes] != r.Revision {
			return nil, ErrConflict
		}
		kinds[r.ID.Bytes] = r.Category
	}
	return kinds, nil
}
func Correct(ctx context.Context, sc *identity.Scope, in Correction) (Result, error) {
	var out Result
	if !category(in.Category) {
		return out, identity.ErrInput
	}
	kinds, err := locked(ctx, sc, in.Items)
	if err != nil {
		return out, err
	}
	for _, r := range in.Items {
		if kinds[r.ID] == in.Category {
			continue
		}
		err = sc.Queries().CorrectSource(ctx, db.CorrectSourceParams{OrgID: id(sc.OrganizationID()), ID: id(r.ID), Category: in.Category, Route: route(in.Category)})
		if err != nil {
			return out, err
		}
		changes, _ := json.Marshal(map[string]string{"from": kinds[r.ID], "to": in.Category})
		if err = sc.Audit(ctx, "source.correct", "source", r.ID, changes); err != nil {
			return out, err
		}
		out.Changed++
	}
	return out, nil
}

func Confirm(ctx context.Context, sc *identity.Scope, in Confirmation) (Result, error) {
	var out Result
	pair := in.Mode == "pair"
	if (pair && len(in.Items) != 2) || (!pair && in.Mode != "front" && in.Mode != "back") ||
		(in.Generate && (in.Count < 5 || in.Count > 10)) || (!in.Generate && in.Count != 0) {
		return out, identity.ErrInput
	}
	kinds, err := locked(ctx, sc, in.Items)
	if err != nil {
		return out, err
	}
	for _, r := range in.Items {
		intent := db.RecordIntentParams{ID: id(uuid.New()), OrgID: id(sc.OrganizationID()), PrimaryID: id(r.ID),
			FaceMode: in.Mode, Route: route(kinds[r.ID]), CreatedBy: id(sc.Account().Member)}
		if pair {
			other := in.Items[1].ID
			if kinds[r.ID] != kinds[other] {
				return out, identity.ErrInput
			}
			intent.SecondaryID = id(other)
		}
		if in.Generate {
			if kinds[r.ID] != "print" {
				return out, identity.ErrInput
			}
			intent.Route = "generate"
			intent.Copies = in.Count
		}
		n, err := sc.Queries().RecordIntent(ctx, intent)
		if err != nil {
			return out, err
		}
		if kinds[r.ID] == "print" {
			version, e := sc.Queries().UploadedVersion(ctx, intent)
			if e != nil {
				return out, e
			}
			if in.Generate && n > 0 {
				_, e = creative.Create(ctx, sc, creative.Settings{Key: uuid.UUID(intent.ID.Bytes), Mode: "variation", Model: "gpt-image-2", Versions: []uuid.UUID{version}, Count: int(in.Count), Width: 1024, Height: 1024, Strength: 60, Transparent: true})
				if e != nil {
					return out, e
				}
			}
		}
		if n > 0 {
			changes, _ := json.Marshal(map[string]any{"intent_id": intent.ID, "route": intent.Route, "mode": in.Mode, "count": in.Count})
			if err = sc.Audit(ctx, "source.confirm", "source", r.ID, changes); err != nil {
				return out, err
			}
			out.Changed += n
		}
		if pair {
			break
		}
	}
	return out, nil
}

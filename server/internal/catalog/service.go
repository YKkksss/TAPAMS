// Package catalog 提供商品库和服装模板库的组织隔离业务服务。
package catalog

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"math/big"
	"regexp"
	"strings"
	"unicode"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgtype"

	"tapams/server/internal/db"
	"tapams/server/internal/identity"
)

var (
	ErrInvalid  = errors.New("商品或模板参数无效")
	ErrMissing  = errors.New("商品或模板不存在")
	ErrConflict = errors.New("商品或模板状态冲突")
)

var codePart = regexp.MustCompile(`^[^+@\s]+$`)
var pricePart = regexp.MustCompile(`^(?:0|[1-9][0-9]*)(?:\.[0-9]{1,4})?$`)

type Service struct{}

func New() *Service { return &Service{} }

type VariantInput struct {
	ColorCode  string `json:"color_code"`
	ColorLabel string `json:"color_label"`
	SizeCode   string `json:"size_code"`
	SizeLabel  string `json:"size_label"`
}
type StyleWrite struct {
	ExpectedVersion uuid.UUID       `json:"expected_version_id,omitempty"`
	StyleCode       string          `json:"style_code"`
	Name            string          `json:"name"`
	Platform        string          `json:"platform"`
	Site            string          `json:"site"`
	CategoryID      string          `json:"category_id"`
	Price           string          `json:"price"`
	Currency        string          `json:"currency"`
	WeightG         int32           `json:"weight_g"`
	Logistics       json.RawMessage `json:"logistics"`
	Attributes      json.RawMessage `json:"attributes"`
	SchemaVersion   string          `json:"schema_version"`
	Variants        []VariantInput  `json:"variants"`
}

// CopyInput 是从已有商品复制新商品时需要用户确认的字段。其余内部 ID 由服务端生成。
type CopyInput struct {
	StyleCode     string `json:"style_code"`
	Name          string `json:"name"`
	CopyTemplates *bool  `json:"copy_templates,omitempty"`
}

// ProductMaterialWrite 是商品素材登记的最小写入模型。
// 素材文件本身已经由资产接口上传，这里只保存资产引用和展示元数据。
type ProductMaterialWrite struct {
	AssetID        string  `json:"asset_id"`
	FileName       string  `json:"file_name"`
	Kind           string  `json:"kind"`
	ColorCode      *string `json:"color_code,omitempty"`
	Side           string  `json:"side,omitempty"`
	Processing     string  `json:"processing,omitempty"`
	RegionSchemeID *string `json:"region_scheme_id,omitempty"`
	SortNo         int32   `json:"sort_no"`
}

// PrintRegionPlacement 使用相对整张底图的归一化 [0, 1] 坐标系描述单个印花框。
type PrintRegionPlacement struct {
	X            float64  `json:"x"`
	Y            float64  `json:"y"`
	Width        float64  `json:"width"`
	Height       float64  `json:"height"`
	RotationDeg  float64  `json:"rotation_deg"`
	PrintWidthMM *float64 `json:"print_width_mm,omitempty"`
}

// PrintRegion 是可印区域方案中的单个区域，显式标明正面或背面以支持双面/拼图底图。
type PrintRegion struct {
	Side      string               `json:"side"`
	Part      string               `json:"part,omitempty"`
	Placement PrintRegionPlacement `json:"placement"`
}

// PrintRegionSchemeWrite 是款式级可复用的可印区域方案。
type PrintRegionSchemeWrite struct {
	ID            string        `json:"id"`
	Name          string        `json:"name"`
	SampleAssetID string        `json:"sample_asset_id"`
	Regions       []PrintRegion `json:"regions"`
}

type ProductMaterialsWrite struct {
	ProductMaterials   []ProductMaterialWrite    `json:"product_materials"`
	PrintRegionSchemes *[]PrintRegionSchemeWrite `json:"print_region_schemes,omitempty"`
}
type Variant struct {
	ID          uuid.UUID `json:"id"`
	ColorCode   string    `json:"color_code"`
	ColorLabel  string    `json:"color_label"`
	SizeCode    string    `json:"size_code"`
	SizeLabel   string    `json:"size_label"`
	GarmentCode string    `json:"garment_code"`
	RowVersion  int64     `json:"row_version"`
}
type Style struct {
	ID            uuid.UUID       `json:"id"`
	StyleCode     string          `json:"style_code"`
	Name          string          `json:"name"`
	VersionID     uuid.UUID       `json:"style_version_id"`
	VersionNo     int32           `json:"version_no"`
	Platform      string          `json:"platform"`
	Site          string          `json:"site"`
	CategoryID    string          `json:"category_id"`
	Price         string          `json:"price"`
	Currency      string          `json:"currency"`
	WeightG       int32           `json:"weight_g"`
	Logistics     json.RawMessage `json:"logistics"`
	Attributes    json.RawMessage `json:"attributes"`
	SchemaVersion string          `json:"schema_version"`
	Archived      bool            `json:"archived"`
	RowVersion    int64           `json:"row_version"`
	Variants      []Variant       `json:"variants"`
}

type SlotInput struct {
	SlotKey     string          `json:"slot_key"`
	Kind        string          `json:"kind"`
	ColorCode   *string         `json:"color_code,omitempty"`
	SortNo      int32           `json:"sort_no"`
	BaseAssetID uuid.UUID       `json:"base_asset_id"`
	Regions     json.RawMessage `json:"regions"`
}
type Slot struct {
	BaseAsset   json.RawMessage `json:"base_asset,omitempty"`
	ID          uuid.UUID       `json:"id"`
	SlotKey     string          `json:"slot_key"`
	Kind        string          `json:"kind"`
	ColorCode   string          `json:"color_code,omitempty"`
	SortNo      int32           `json:"sort_no"`
	BaseAssetID uuid.UUID       `json:"base_asset_id"`
	Regions     json.RawMessage `json:"regions"`
}
type Template struct {
	ID           uuid.UUID `json:"id"`
	StyleID      uuid.UUID `json:"style_id"`
	SetKey       string    `json:"set_key"`
	Name         string    `json:"name"`
	VersionID    uuid.UUID `json:"template_version_id"`
	VersionNo    int32     `json:"version_no"`
	LayoutSchema int32     `json:"layout_schema"`
	Frozen       bool      `json:"frozen"`
	RowVersion   int64     `json:"row_version"`
	Slots        []Slot    `json:"slots"`
}

func textJSON(raw json.RawMessage, fallback string) ([]byte, error) {
	if len(raw) == 0 {
		return []byte(fallback), nil
	}
	var v any
	if json.Unmarshal(raw, &v) != nil {
		return nil, ErrInvalid
	}
	return raw, nil
}
func validateStyle(in StyleWrite) error {
	in.StyleCode = strings.TrimSpace(in.StyleCode)
	in.Name = strings.TrimSpace(in.Name)
	in.Platform = strings.TrimSpace(in.Platform)
	in.Site = strings.TrimSpace(in.Site)
	in.CategoryID = strings.TrimSpace(in.CategoryID)
	in.Currency = strings.ToUpper(strings.TrimSpace(in.Currency))
	in.SchemaVersion = strings.TrimSpace(in.SchemaVersion)
	if !codePart.MatchString(in.StyleCode) || in.Name == "" || in.Platform == "" || in.Site == "" || in.CategoryID == "" || in.Currency == "" || !regexp.MustCompile(`^[A-Z]{3}$`).MatchString(in.Currency) || !pricePart.MatchString(strings.TrimSpace(in.Price)) || in.WeightG <= 0 || len(in.Variants) == 0 || len(in.Variants) > 1000 {
		return ErrInvalid
	}
	seen := map[string]bool{}
	for _, v := range in.Variants {
		if !codePart.MatchString(strings.TrimSpace(v.ColorCode)) || !codePart.MatchString(strings.TrimSpace(v.SizeCode)) || strings.TrimSpace(v.ColorLabel) == "" || strings.TrimSpace(v.SizeLabel) == "" {
			return ErrInvalid
		}
		key := strings.TrimSpace(v.ColorCode) + "|" + strings.TrimSpace(v.SizeCode)
		if seen[key] {
			return ErrInvalid
		}
		seen[key] = true
	}
	return nil
}
func uuidOf(v pgtype.UUID) uuid.UUID {
	if !v.Valid {
		return uuid.Nil
	}
	return uuid.UUID(v.Bytes)
}
func timeString(v pgtype.Timestamptz) string {
	if !v.Valid {
		return ""
	}
	return v.Time.UTC().Format("2006-01-02T15:04:05.000Z")
}
func numericString(v pgtype.Numeric) string {
	if !v.Valid {
		return "0"
	}
	if v.Int != nil {
		s := v.Int.String()
		if v.Exp < 0 {
			n := int(-v.Exp)
			if len(s) <= n {
				s = strings.Repeat("0", n-len(s)+1) + s
			}
			s = s[:len(s)-n] + "." + s[len(s)-n:]
		}
		if v.NaN {
			return "NaN"
		}
		return s
	}
	return ""
}

func styleOutput(ctx context.Context, q *db.Queries, row db.AppStyle) (Style, error) {
	v, err := q.CatalogGetLatestStyleVersion(ctx, row.OrgID, row.ID)
	if errors.Is(err, pgx.ErrNoRows) {
		return Style{ID: uuidOf(row.ID), StyleCode: row.StyleCode, Name: row.Name, Archived: row.ArchivedAt.Valid, RowVersion: row.RowVersion}, nil
	}
	if err != nil {
		return Style{}, err
	}
	variants, err := q.CatalogListVariants(ctx, row.OrgID, row.ID, false)
	if err != nil {
		return Style{}, err
	}
	out := Style{ID: uuidOf(row.ID), StyleCode: row.StyleCode, Name: row.Name, VersionID: uuidOf(v.ID), VersionNo: v.VersionNo, Platform: v.Platform, Site: v.Site, CategoryID: v.CategoryID, Price: numericString(v.Price), Currency: v.Currency, WeightG: v.WeightG, Logistics: v.Logistics, Attributes: v.Attributes, SchemaVersion: v.SchemaVersion, Archived: row.ArchivedAt.Valid, RowVersion: row.RowVersion, Variants: make([]Variant, 0, len(variants))}
	for _, item := range variants {
		out.Variants = append(out.Variants, Variant{ID: uuidOf(item.ID), ColorCode: item.ColorCode, ColorLabel: item.ColorLabel, SizeCode: item.SizeCode, SizeLabel: item.SizeLabel, GarmentCode: item.GarmentCode, RowVersion: item.RowVersion})
	}
	return out, nil
}

func (s *Service) ListStyles(ctx context.Context, sc *identity.Scope, keyword string, includeArchived bool) ([]Style, error) {
	rows, err := sc.Queries().CatalogListStyles(ctx, db.CatalogListStylesParams{OrgID: pgtype.UUID{Bytes: sc.OrganizationID(), Valid: true}, IncludeArchived: includeArchived, Keyword: strings.TrimSpace(keyword), PageSize: 200})
	if err != nil {
		return nil, err
	}
	out := make([]Style, 0, len(rows))
	for _, row := range rows {
		item, e := styleOutput(ctx, sc.Queries(), row)
		if e != nil {
			return nil, e
		}
		out = append(out, item)
	}
	return out, nil
}
func (s *Service) GetStyle(ctx context.Context, sc *identity.Scope, id uuid.UUID) (Style, error) {
	row, e := sc.Queries().CatalogGetStyle(ctx, pgtype.UUID{Bytes: sc.OrganizationID(), Valid: true}, pgtype.UUID{Bytes: id, Valid: true})
	if errors.Is(e, pgx.ErrNoRows) {
		return Style{}, ErrMissing
	}
	if e != nil {
		return Style{}, e
	}
	return styleOutput(ctx, sc.Queries(), row)
}

// CopyStyle 在同一事务内复制商品基础资料、规格、素材方案和当前模板。
// 图片资产继续复用原引用，但所有商品、版本、模板和方案记录都生成新 ID。
func (s *Service) CopyStyle(ctx context.Context, sc *identity.Scope, sourceID uuid.UUID, in CopyInput) (Style, error) {
	if sourceID == uuid.Nil {
		return Style{}, ErrInvalid
	}
	org := pgtype.UUID{Bytes: sc.OrganizationID(), Valid: true}
	source, err := sc.Queries().CatalogLockStyle(ctx, org, pgtype.UUID{Bytes: sourceID, Valid: true})
	if errors.Is(err, pgx.ErrNoRows) {
		return Style{}, ErrMissing
	}
	if err != nil {
		return Style{}, err
	}
	if source.ArchivedAt.Valid {
		return Style{}, ErrConflict
	}
	latest, err := sc.Queries().CatalogGetLatestStyleVersion(ctx, org, source.ID)
	if err != nil {
		return Style{}, err
	}
	variants, err := sc.Queries().CatalogListVariants(ctx, org, source.ID, false)
	if err != nil {
		return Style{}, err
	}
	styleCode := strings.TrimSpace(in.StyleCode)
	name := strings.TrimSpace(in.Name)
	if styleCode == "" || name == "" {
		return Style{}, ErrInvalid
	}
	if exists, e := sc.Queries().CatalogStyleCodeExists(ctx, org, styleCode); e != nil {
		return Style{}, e
	} else if exists {
		return Style{}, ErrConflict
	}

	copyTemplates := in.CopyTemplates == nil || *in.CopyTemplates
	templates := make([]Template, 0)
	if copyTemplates {
		templates, err = s.ListTemplates(ctx, sc, sourceID)
		if err != nil {
			return Style{}, err
		}
	}
	attrs, err := cloneStyleAttributes(latest.Attributes, copyTemplates)
	if err != nil {
		return Style{}, err
	}
	logistics, err := cloneStyleLogistics(latest.Logistics)
	if err != nil {
		return Style{}, err
	}
	styleInput := StyleWrite{
		StyleCode: styleCode, Name: name, Platform: latest.Platform, Site: latest.Site,
		CategoryID: latest.CategoryID, Price: numericString(latest.Price), Currency: latest.Currency,
		WeightG: latest.WeightG, Logistics: logistics, Attributes: attrs,
		SchemaVersion: latest.SchemaVersion, Variants: make([]VariantInput, 0, len(variants)),
	}
	for _, variant := range variants {
		styleInput.Variants = append(styleInput.Variants, VariantInput{ColorCode: variant.ColorCode, ColorLabel: variant.ColorLabel, SizeCode: variant.SizeCode, SizeLabel: variant.SizeLabel})
	}
	if err := validateStyle(styleInput); err != nil {
		return Style{}, err
	}

	newStyleID := uuid.New()
	newStyle, err := sc.Queries().CatalogCreateStyle(ctx, db.AppStyle{ID: pgtype.UUID{Bytes: newStyleID, Valid: true}, OrgID: org, StyleCode: styleCode, Name: name})
	if err != nil {
		if isUniqueViolation(err) {
			return Style{}, ErrConflict
		}
		return Style{}, err
	}
	templateVersions := map[string]string{}
	for _, template := range templates {
		copy, e := s.CreateTemplate(ctx, sc, newStyleID, TemplateWrite{
			SetKey: template.SetKey, Name: template.Name, LayoutSchema: template.LayoutSchema,
			Slots: templateSlotsInput(template.Slots),
		})
		if e != nil {
			if isUniqueViolation(e) {
				return Style{}, ErrConflict
			}
			return Style{}, e
		}
		templateVersions[template.VersionID.String()] = copy.VersionID.String()
	}
	attrs, err = remapTemplatePriceRules(attrs, templateVersions)
	if err != nil {
		return Style{}, err
	}
	version, err := sc.Queries().CatalogCreateStyleVersion(ctx, db.AppStyleVersion{
		ID: pgtype.UUID{Bytes: uuid.New(), Valid: true}, OrgID: org, StyleID: newStyle.ID, VersionNo: 1,
		Platform: styleInput.Platform, Site: styleInput.Site, CategoryID: styleInput.CategoryID,
		Price: parseNumeric(styleInput.Price), Currency: styleInput.Currency, WeightG: styleInput.WeightG,
		Logistics: logistics, Attributes: attrs, SchemaVersion: styleInput.SchemaVersion,
	})
	if err != nil {
		return Style{}, err
	}
	_ = version
	for _, variant := range styleInput.Variants {
		if _, err = sc.Queries().CatalogCreateVariant(ctx, db.AppVariant{
			ID: pgtype.UUID{Bytes: uuid.New(), Valid: true}, OrgID: org, StyleID: newStyle.ID,
			ColorCode: strings.TrimSpace(variant.ColorCode), ColorLabel: strings.TrimSpace(variant.ColorLabel),
			SizeCode: strings.TrimSpace(variant.SizeCode), SizeLabel: strings.TrimSpace(variant.SizeLabel),
			GarmentCode: styleCode + "+" + strings.TrimSpace(variant.ColorCode) + "+" + strings.TrimSpace(variant.SizeCode),
		}); err != nil {
			if isUniqueViolation(err) {
				return Style{}, ErrConflict
			}
			return Style{}, err
		}
	}
	changes, _ := json.Marshal(map[string]any{"source_style_id": sourceID, "new_style_id": newStyleID, "copy_templates": copyTemplates})
	if err := sc.Audit(ctx, "catalog.style.copy", "style", newStyleID, changes); err != nil {
		return Style{}, err
	}
	return styleOutput(ctx, sc.Queries(), newStyle)
}

func templateSlotsInput(slots []Slot) []SlotInput {
	result := make([]SlotInput, 0, len(slots))
	for _, slot := range slots {
		var color *string
		if slot.ColorCode != "" {
			value := slot.ColorCode
			color = &value
		}
		result = append(result, SlotInput{SlotKey: slot.SlotKey, Kind: slot.Kind, ColorCode: color, SortNo: slot.SortNo, BaseAssetID: slot.BaseAssetID, Regions: slot.Regions})
	}
	return result
}

func cloneStyleAttributes(raw json.RawMessage, copyTemplates bool) (json.RawMessage, error) {
	attrs := map[string]json.RawMessage{}
	if len(raw) > 0 && json.Unmarshal(raw, &attrs) != nil {
		return nil, ErrInvalid
	}
	// 妙手店铺、仓库、品牌和待提交状态都属于外部身份，复制后必须重新核对，不能沿用原商品。
	delete(attrs, "miaoshou")
	delete(attrs, "miaoshou_metadata")
	delete(attrs, "pending_tk")
	if !copyTemplates {
		delete(attrs, "template_prices")
	}
	var schemes []PrintRegionSchemeWrite
	if value, ok := attrs["print_region_schemes"]; ok {
		if json.Unmarshal(value, &schemes) != nil {
			return nil, ErrInvalid
		}
		mapping := make(map[string]string, len(schemes))
		for index := range schemes {
			old := strings.TrimSpace(schemes[index].ID)
			fresh := uuid.NewString()
			if old != "" {
				mapping[old] = fresh
			}
			schemes[index].ID = fresh
		}
		encoded, err := json.Marshal(schemes)
		if err != nil {
			return nil, err
		}
		attrs["print_region_schemes"] = encoded
		if value, ok := attrs["product_materials"]; ok && len(mapping) > 0 {
			var materials []ProductMaterialWrite
			if json.Unmarshal(value, &materials) != nil {
				return nil, ErrInvalid
			}
			for index := range materials {
				if materials[index].RegionSchemeID == nil {
					continue
				}
				if fresh, ok := mapping[strings.TrimSpace(*materials[index].RegionSchemeID)]; ok {
					*materials[index].RegionSchemeID = fresh
				}
			}
			encoded, err = json.Marshal(materials)
			if err != nil {
				return nil, err
			}
			attrs["product_materials"] = encoded
		}
	}
	return json.Marshal(attrs)
}

func cloneStyleLogistics(raw json.RawMessage) (json.RawMessage, error) {
	logistics := map[string]json.RawMessage{}
	if len(raw) > 0 && json.Unmarshal(raw, &logistics) != nil {
		return nil, ErrInvalid
	}
	// 仓库归属跟随店铺配置，不应把源商品的妙手仓库 ID 带到新商品。
	delete(logistics, "tk_warehouses")
	return json.Marshal(logistics)
}

func remapTemplatePriceRules(raw json.RawMessage, versions map[string]string) (json.RawMessage, error) {
	if len(versions) == 0 {
		attrs := map[string]json.RawMessage{}
		if len(raw) == 0 {
			return raw, nil
		}
		if json.Unmarshal(raw, &attrs) != nil {
			return nil, ErrInvalid
		}
		delete(attrs, "template_prices")
		return json.Marshal(attrs)
	}
	attrs := map[string]json.RawMessage{}
	if json.Unmarshal(raw, &attrs) != nil {
		return nil, ErrInvalid
	}
	value, ok := attrs["template_prices"]
	if !ok {
		return raw, nil
	}
	prices := map[string]json.RawMessage{}
	if json.Unmarshal(value, &prices) != nil {
		return nil, ErrInvalid
	}
	remapped := make(map[string]json.RawMessage, len(prices))
	for old, rule := range prices {
		if fresh, ok := versions[old]; ok {
			remapped[fresh] = rule
		}
	}
	encoded, err := json.Marshal(remapped)
	if err != nil {
		return nil, err
	}
	attrs["template_prices"] = encoded
	return json.Marshal(attrs)
}

func isUniqueViolation(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "23505"
}

func (s *Service) CreateStyle(ctx context.Context, sc *identity.Scope, in StyleWrite) (Style, error) {
	if err := validateStyle(in); err != nil {
		return Style{}, err
	}
	org := pgtype.UUID{Bytes: sc.OrganizationID(), Valid: true}
	sid := uuid.New()
	row, err := sc.Queries().CatalogCreateStyle(ctx, db.AppStyle{ID: pgtype.UUID{Bytes: sid, Valid: true}, OrgID: org, StyleCode: strings.TrimSpace(in.StyleCode), Name: strings.TrimSpace(in.Name)})
	if err != nil {
		return Style{}, err
	}
	logistics, err := textJSON(in.Logistics, "{}")
	if err != nil {
		return Style{}, err
	}
	attrs, err := textJSON(in.Attributes, "{}")
	if err != nil {
		return Style{}, err
	}
	version, err := sc.Queries().CatalogCreateStyleVersion(ctx, db.AppStyleVersion{ID: pgtype.UUID{Bytes: uuid.New(), Valid: true}, OrgID: org, StyleID: row.ID, VersionNo: 1, Platform: strings.TrimSpace(in.Platform), Site: strings.TrimSpace(in.Site), CategoryID: strings.TrimSpace(in.CategoryID), Price: parseNumeric(in.Price), Currency: strings.ToUpper(strings.TrimSpace(in.Currency)), WeightG: in.WeightG, Logistics: logistics, Attributes: attrs, SchemaVersion: strings.TrimSpace(in.SchemaVersion)})
	if err != nil {
		return Style{}, err
	}
	_ = version
	for _, v := range in.Variants {
		color := strings.TrimSpace(v.ColorCode)
		size := strings.TrimSpace(v.SizeCode)
		_, err = sc.Queries().CatalogCreateVariant(ctx, db.AppVariant{ID: pgtype.UUID{Bytes: uuid.New(), Valid: true}, OrgID: org, StyleID: row.ID, ColorCode: color, ColorLabel: strings.TrimSpace(v.ColorLabel), SizeCode: size, SizeLabel: strings.TrimSpace(v.SizeLabel), GarmentCode: strings.TrimSpace(in.StyleCode) + "+" + color + "+" + size})
		if err != nil {
			return Style{}, err
		}
	}
	if err := sc.Audit(ctx, "catalog.style.create", "style", sid, nil); err != nil {
		return Style{}, err
	}
	return styleOutput(ctx, sc.Queries(), row)
}

func parseNumeric(v string) pgtype.Numeric {
	raw := strings.TrimSpace(v)
	parts := strings.SplitN(raw, ".", 2)
	digits := parts[0]
	exp := int32(0)
	if len(parts) == 2 {
		digits += parts[1]
		exp = -int32(len(parts[1]))
	}
	n := new(big.Int)
	n.SetString(digits, 10)
	return pgtype.Numeric{Int: n, Exp: exp, Valid: true}
}

func (s *Service) ArchiveStyle(ctx context.Context, sc *identity.Scope, id uuid.UUID) error {
	if id == uuid.Nil {
		return ErrInvalid
	}
	if err := sc.Queries().CatalogArchiveStyle(ctx, pgtype.UUID{Bytes: sc.OrganizationID(), Valid: true}, pgtype.UUID{Bytes: id, Valid: true}); err != nil {
		return err
	}
	return sc.Audit(ctx, "catalog.style.archive", "style", id, nil)
}
func (s *Service) UpdateStyle(ctx context.Context, sc *identity.Scope, id uuid.UUID, in StyleWrite) (Style, error) {
	if id == uuid.Nil || validateStyle(in) != nil {
		return Style{}, ErrInvalid
	}
	org := pgtype.UUID{Bytes: sc.OrganizationID(), Valid: true}
	row, e := sc.Queries().CatalogLockStyle(ctx, org, pgtype.UUID{Bytes: id, Valid: true})
	if errors.Is(e, pgx.ErrNoRows) {
		return Style{}, ErrMissing
	}
	if e != nil {
		return Style{}, e
	}
	if row.ArchivedAt.Valid {
		return Style{}, ErrConflict
	}
	if row.StyleCode != strings.TrimSpace(in.StyleCode) {
		return Style{}, ErrConflict
	}
	latest, e := sc.Queries().CatalogGetLatestStyleVersion(ctx, org, row.ID)
	if e != nil {
		return Style{}, e
	}
	logistics, e := textJSON(in.Logistics, "{}")
	if e != nil {
		return Style{}, e
	}
	attrs, e := textJSON(in.Attributes, "{}")
	if e != nil {
		return Style{}, e
	}
	if in.ExpectedVersion != uuid.Nil {
		if in.ExpectedVersion != uuid.UUID(latest.ID.Bytes) {
			return Style{}, ErrConflict
		}
		// 素材与可印区域方案只通过专用登记接口维护，普通编辑不能回写旧列表。
		var incoming, stored map[string]json.RawMessage
		if json.Unmarshal(attrs, &incoming) != nil || incoming == nil || json.Unmarshal(latest.Attributes, &stored) != nil {
			return Style{}, ErrInvalid
		}
		for _, protectedKey := range []string{"product_materials", "print_region_schemes"} {
			delete(incoming, protectedKey)
			if current, ok := stored[protectedKey]; ok {
				incoming[protectedKey] = current
			}
		}
		attrs, e = json.Marshal(incoming)
		if e != nil {
			return Style{}, e
		}
	}
	if e = sc.Queries().CatalogUpdateStyle(ctx, org, row.ID, strings.TrimSpace(in.Name)); e != nil {
		return Style{}, e
	}
	if _, e = sc.Queries().CatalogCreateStyleVersion(ctx, db.AppStyleVersion{ID: pgtype.UUID{Bytes: uuid.New(), Valid: true}, OrgID: org, StyleID: row.ID, VersionNo: latest.VersionNo + 1, Platform: strings.TrimSpace(in.Platform), Site: strings.TrimSpace(in.Site), CategoryID: strings.TrimSpace(in.CategoryID), Price: parseNumeric(in.Price), Currency: strings.ToUpper(strings.TrimSpace(in.Currency)), WeightG: in.WeightG, Logistics: logistics, Attributes: attrs, SchemaVersion: strings.TrimSpace(in.SchemaVersion)}); e != nil {
		return Style{}, e
	}
	variants := make([]db.AppVariant, len(in.Variants))
	for i, v := range in.Variants {
		variants[i] = db.AppVariant{
			ColorCode: strings.TrimSpace(v.ColorCode), ColorLabel: strings.TrimSpace(v.ColorLabel),
			SizeCode: strings.TrimSpace(v.SizeCode), SizeLabel: strings.TrimSpace(v.SizeLabel),
		}
	}
	if e = sc.Queries().CatalogSyncVariants(ctx, row, variants); e != nil {
		return Style{}, e
	}
	if e = sc.Audit(ctx, "catalog.style.update", "style", id, nil); e != nil {
		return Style{}, e
	}
	row.Name = strings.TrimSpace(in.Name)
	return styleOutput(ctx, sc.Queries(), row)
}

func isFinite(v float64) bool {
	return !math.IsNaN(v) && !math.IsInf(v, 0)
}

func validateProductMaterialsWrite(in ProductMaterialsWrite) error {
	if in.ProductMaterials == nil || len(in.ProductMaterials) > 1000 {
		return ErrInvalid
	}
	for _, material := range in.ProductMaterials {
		if strings.TrimSpace(material.AssetID) == "" || len(material.AssetID) > 128 || len(material.FileName) > 512 || material.SortNo < 0 {
			return ErrInvalid
		}
		if material.Kind != "model" && material.Kind != "blank" && material.Kind != "size" && material.Kind != "detail" {
			return ErrInvalid
		}
		if material.Side != "" && material.Side != "front" && material.Side != "back" && material.Side != "pair" && material.Side != "unknown" {
			return ErrInvalid
		}
		if material.Processing != "" && material.Processing != "print" && material.Processing != "original" && material.Processing != "pending" {
			return ErrInvalid
		}
		if material.RegionSchemeID != nil && len(strings.TrimSpace(*material.RegionSchemeID)) > 128 {
			return ErrInvalid
		}
	}
	if in.PrintRegionSchemes == nil {
		return nil
	}
	if len(*in.PrintRegionSchemes) > 200 {
		return ErrInvalid
	}
	seenIDs := make(map[string]struct{}, len(*in.PrintRegionSchemes))
	for _, scheme := range *in.PrintRegionSchemes {
		schemeID := strings.TrimSpace(scheme.ID)
		name := strings.TrimSpace(scheme.Name)
		sampleID := strings.TrimSpace(scheme.SampleAssetID)
		if schemeID == "" || len(schemeID) > 128 || name == "" || len(name) > 128 || sampleID == "" || len(sampleID) > 128 {
			return ErrInvalid
		}
		if _, dup := seenIDs[schemeID]; dup {
			return ErrInvalid
		}
		seenIDs[schemeID] = struct{}{}
		if len(scheme.Regions) == 0 || len(scheme.Regions) > 20 {
			return ErrInvalid
		}
		for _, region := range scheme.Regions {
			if region.Side != "front" && region.Side != "back" || !validPartName(region.Part) {
				return ErrInvalid
			}
			p := region.Placement
			if !isFinite(p.X) || !isFinite(p.Y) || !isFinite(p.Width) || !isFinite(p.Height) || !isFinite(p.RotationDeg) {
				return ErrInvalid
			}
			if p.X < 0 || p.X > 1 || p.Y < 0 || p.Y > 1 || p.Width <= 0 || p.Width > 1 || p.Height <= 0 || p.Height > 1 {
				return ErrInvalid
			}
			if p.X+p.Width > 1.001 || p.Y+p.Height > 1.001 {
				return ErrInvalid
			}
			if p.RotationDeg < -180 || p.RotationDeg > 180 {
				return ErrInvalid
			}
			if p.PrintWidthMM != nil && (!isFinite(*p.PrintWidthMM) || *p.PrintWidthMM <= 0 || *p.PrintWidthMM > 2000) {
				return ErrInvalid
			}
		}
	}
	return nil
}

// 旧框未记录部位时仍按原来的正背面处理。
func validPartName(part string) bool {
	return part == strings.TrimSpace(part) && len([]rune(part)) <= 24 && strings.IndexFunc(part, unicode.IsControl) < 0
}

// UpdateMaterials 只更新商品素材登记及可选的可印区域方案，避免旧商品的无关字段阻塞图片保存。
func (s *Service) UpdateMaterials(ctx context.Context, sc *identity.Scope, id uuid.UUID, in ProductMaterialsWrite) (Style, error) {
	if id == uuid.Nil {
		return Style{}, ErrInvalid
	}
	if err := validateProductMaterialsWrite(in); err != nil {
		return Style{}, err
	}
	org := pgtype.UUID{Bytes: sc.OrganizationID(), Valid: true}
	row, err := sc.Queries().CatalogLockStyle(ctx, org, pgtype.UUID{Bytes: id, Valid: true})
	if errors.Is(err, pgx.ErrNoRows) {
		return Style{}, ErrMissing
	}
	if err != nil {
		return Style{}, err
	}
	if row.ArchivedAt.Valid {
		return Style{}, ErrConflict
	}
	latest, err := sc.Queries().CatalogGetLatestStyleVersion(ctx, org, row.ID)
	if errors.Is(err, pgx.ErrNoRows) {
		return Style{}, ErrMissing
	}
	if err != nil {
		return Style{}, err
	}
	if latest.FrozenAt.Valid {
		return Style{}, ErrConflict
	}
	materials, err := json.Marshal(in.ProductMaterials)
	if err != nil {
		return Style{}, ErrInvalid
	}
	var schemes []byte
	if in.PrintRegionSchemes != nil {
		schemes, err = json.Marshal(*in.PrintRegionSchemes)
		if err != nil {
			return Style{}, ErrInvalid
		}
	}
	updated, err := sc.Queries().CatalogUpdateStyleMaterials(ctx, org, row.ID, latest.ID, materials, schemes)
	if err != nil {
		return Style{}, err
	}
	if !updated {
		return Style{}, ErrConflict
	}
	if err := sc.Audit(ctx, "catalog.style.materials.update", "style", id, nil); err != nil {
		return Style{}, err
	}
	return styleOutput(ctx, sc.Queries(), row)
}

func templateOutput(ctx context.Context, q *db.Queries, set db.AppTemplateSet) (Template, error) {
	v, e := q.CatalogGetLatestTemplateVersion(ctx, set.OrgID, set.ID)
	if errors.Is(e, pgx.ErrNoRows) {
		return Template{ID: uuidOf(set.ID), StyleID: uuidOf(set.StyleID), SetKey: set.SetKey, Name: set.Name, Frozen: false, RowVersion: set.RowVersion}, nil
	}
	if e != nil {
		return Template{}, e
	}
	return templateOutputVersion(ctx, q, set, v)
}

func templateOutputVersion(ctx context.Context, q *db.Queries, set db.AppTemplateSet, v db.AppTemplateVersion) (Template, error) {
	slots, e := q.CatalogListTemplateSlots(ctx, set.OrgID, v.ID)
	if e != nil {
		return Template{}, e
	}
	out := Template{ID: uuidOf(set.ID), StyleID: uuidOf(set.StyleID), SetKey: set.SetKey, Name: set.Name, VersionID: uuidOf(v.ID), VersionNo: v.VersionNo, LayoutSchema: v.LayoutSchema, Frozen: v.FrozenAt.Valid, RowVersion: set.RowVersion, Slots: make([]Slot, 0, len(slots))}
	for _, slot := range slots {
		item := Slot{ID: uuidOf(slot.ID), SlotKey: slot.SlotKey, Kind: slot.Kind, SortNo: slot.SortNo, BaseAssetID: uuidOf(slot.BaseAssetID), BaseAsset: slot.BaseAsset, Regions: slot.Regions}
		if slot.ColorCode.Valid {
			item.ColorCode = slot.ColorCode.String
		}
		out.Slots = append(out.Slots, item)
	}
	return out, nil
}
func (s *Service) ListTemplates(ctx context.Context, sc *identity.Scope, styleID uuid.UUID) ([]Template, error) {
	sets, e := sc.Queries().CatalogListTemplateSets(ctx, pgtype.UUID{Bytes: sc.OrganizationID(), Valid: true}, pgtype.UUID{Bytes: styleID, Valid: true}, false)
	if e != nil {
		return nil, e
	}
	out := make([]Template, 0, len(sets))
	for _, set := range sets {
		// 组合页只需要当前生效的模板配置。历史版本仍保留在数据库中，供已生成发布稿追溯，
		// 但不能继续作为可选模板返回，否则同一套系会被平铺成多个版本并可能误选旧快照。
		version, e := sc.Queries().CatalogGetLatestTemplateVersion(ctx, set.OrgID, set.ID)
		if errors.Is(e, pgx.ErrNoRows) {
			continue
		}
		if e != nil {
			return nil, e
		}
		item, e := templateOutputVersion(ctx, sc.Queries(), set, version)
		if e != nil {
			return nil, e
		}
		out = append(out, item)
	}
	return out, nil
}
func (s *Service) GetTemplate(ctx context.Context, sc *identity.Scope, id uuid.UUID) (Template, error) {
	set, e := sc.Queries().CatalogGetTemplateSet(ctx, pgtype.UUID{Bytes: sc.OrganizationID(), Valid: true}, pgtype.UUID{Bytes: id, Valid: true})
	if errors.Is(e, pgx.ErrNoRows) {
		return Template{}, ErrMissing
	}
	if e != nil {
		return Template{}, e
	}
	return templateOutput(ctx, sc.Queries(), set)
}

func validateTemplate(in TemplateWrite) error {
	if !codePart.MatchString(strings.TrimSpace(in.SetKey)) || strings.TrimSpace(in.Name) == "" || in.LayoutSchema <= 0 || len(in.Slots) == 0 || len(in.Slots) > 1000 {
		return ErrInvalid
	}
	seen := map[string]bool{}
	for _, slot := range in.Slots {
		if !codePart.MatchString(strings.TrimSpace(slot.SlotKey)) || slot.Kind != "main" && slot.Kind != "sku" && slot.Kind != "detail" || slot.SortNo < 0 || slot.BaseAssetID == uuid.Nil || seen[slot.SlotKey] {
			return ErrInvalid
		}
		seen[slot.SlotKey] = true
		if len(slot.Regions) == 0 {
			slot.Regions = []byte(`{"placements":[]}`)
		}
		raw := slot.Regions
		var wrapped struct {
			Placements json.RawMessage `json:"placements"`
		}
		if json.Unmarshal(raw, &wrapped) == nil {
			raw = wrapped.Placements
		}
		var regions []struct {
			Part string `json:"part"`
		}
		if len(raw) > 0 && json.Unmarshal(raw, &regions) != nil {
			return ErrInvalid
		}
		for _, r := range regions {
			if !validPartName(r.Part) {
				return ErrInvalid
			}
		}
	}
	return nil
}

type TemplateWrite struct {
	SetKey       string      `json:"set_key"`
	Name         string      `json:"name"`
	LayoutSchema int32       `json:"layout_schema"`
	Slots        []SlotInput `json:"slots"`
}

func (s *Service) CreateTemplate(ctx context.Context, sc *identity.Scope, styleID uuid.UUID, in TemplateWrite) (Template, error) {
	if styleID == uuid.Nil || validateTemplate(in) != nil {
		return Template{}, ErrInvalid
	}
	org := pgtype.UUID{Bytes: sc.OrganizationID(), Valid: true}
	if _, e := sc.Queries().CatalogGetStyle(ctx, org, pgtype.UUID{Bytes: styleID, Valid: true}); e != nil {
		if errors.Is(e, pgx.ErrNoRows) {
			return Template{}, ErrMissing
		}
		return Template{}, e
	}
	set, err := sc.Queries().CatalogCreateTemplateSet(ctx, db.AppTemplateSet{ID: pgtype.UUID{Bytes: uuid.New(), Valid: true}, OrgID: org, StyleID: pgtype.UUID{Bytes: styleID, Valid: true}, SetKey: strings.TrimSpace(in.SetKey), Name: strings.TrimSpace(in.Name)})
	if err != nil {
		return Template{}, err
	}
	version, err := sc.Queries().CatalogCreateTemplateVersion(ctx, db.AppTemplateVersion{ID: pgtype.UUID{Bytes: uuid.New(), Valid: true}, OrgID: org, SetID: set.ID, VersionNo: 1, LayoutSchema: in.LayoutSchema})
	if err != nil {
		return Template{}, err
	}
	for _, slot := range in.Slots {
		regions, _ := textJSON(slot.Regions, `{"placements":[]}`)
		color := pgtype.Text{}
		if slot.ColorCode != nil {
			color = pgtype.Text{String: strings.TrimSpace(*slot.ColorCode), Valid: true}
		}
		if _, err = sc.Queries().CatalogCreateTemplateSlot(ctx, db.AppTemplateSlot{ID: pgtype.UUID{Bytes: uuid.New(), Valid: true}, OrgID: org, TemplateVersionID: version.ID, SlotKey: strings.TrimSpace(slot.SlotKey), Kind: slot.Kind, ColorCode: color, SortNo: slot.SortNo, BaseAssetID: pgtype.UUID{Bytes: slot.BaseAssetID, Valid: true}, Regions: regions}); err != nil {
			return Template{}, err
		}
	}
	if err := sc.Audit(ctx, "catalog.template.create", "template_set", uuidOf(set.ID), nil); err != nil {
		return Template{}, err
	}
	return templateOutput(ctx, sc.Queries(), set)
}
func (s *Service) ArchiveTemplate(ctx context.Context, sc *identity.Scope, id uuid.UUID) error {
	if id == uuid.Nil {
		return ErrInvalid
	}
	if err := sc.Queries().CatalogArchiveTemplateSet(ctx, pgtype.UUID{Bytes: sc.OrganizationID(), Valid: true}, pgtype.UUID{Bytes: id, Valid: true}); err != nil {
		return err
	}
	return sc.Audit(ctx, "catalog.template.archive", "template_set", id, nil)
}

// FreezeTemplate 冻结模板套系当前版本，后续编辑必须另存新版本。
func (s *Service) FreezeTemplate(ctx context.Context, sc *identity.Scope, id uuid.UUID) (Template, error) {
	if id == uuid.Nil {
		return Template{}, ErrInvalid
	}
	org := pgtype.UUID{Bytes: sc.OrganizationID(), Valid: true}
	set, err := sc.Queries().CatalogGetTemplateSet(ctx, org, pgtype.UUID{Bytes: id, Valid: true})
	if errors.Is(err, pgx.ErrNoRows) {
		return Template{}, ErrMissing
	}
	if err != nil {
		return Template{}, err
	}
	if set.ArchivedAt.Valid {
		return Template{}, ErrConflict
	}
	if err := sc.Queries().CatalogFreezeTemplateVersion(ctx, org, set.ID); err != nil {
		return Template{}, err
	}
	if err := sc.Audit(ctx, "catalog.template.freeze", "template_set", id, nil); err != nil {
		return Template{}, err
	}
	return templateOutput(ctx, sc.Queries(), set)
}

// UnfreezeTemplate 解除模板套系当前版本冻结，允许继续编辑当前版本。
func (s *Service) UnfreezeTemplate(ctx context.Context, sc *identity.Scope, id uuid.UUID) (Template, error) {
	if id == uuid.Nil {
		return Template{}, ErrInvalid
	}
	org := pgtype.UUID{Bytes: sc.OrganizationID(), Valid: true}
	set, err := sc.Queries().CatalogGetTemplateSet(ctx, org, pgtype.UUID{Bytes: id, Valid: true})
	if errors.Is(err, pgx.ErrNoRows) {
		return Template{}, ErrMissing
	}
	if err != nil {
		return Template{}, err
	}
	if set.ArchivedAt.Valid {
		return Template{}, ErrConflict
	}
	if err := sc.Queries().CatalogUnfreezeTemplateVersion(ctx, org, set.ID); err != nil {
		return Template{}, err
	}
	if err := sc.Audit(ctx, "catalog.template.unfreeze", "template_set", id, nil); err != nil {
		return Template{}, err
	}
	return templateOutput(ctx, sc.Queries(), set)
}
func (s *Service) SaveTemplate(ctx context.Context, sc *identity.Scope, id uuid.UUID, in TemplateWrite) (Template, error) {
	if id == uuid.Nil || validateTemplate(in) != nil {
		return Template{}, ErrInvalid
	}
	org := pgtype.UUID{Bytes: sc.OrganizationID(), Valid: true}
	set, e := sc.Queries().CatalogGetTemplateSet(ctx, org, pgtype.UUID{Bytes: id, Valid: true})
	if errors.Is(e, pgx.ErrNoRows) {
		return Template{}, ErrMissing
	}
	if e != nil {
		return Template{}, e
	}
	if set.ArchivedAt.Valid {
		return Template{}, ErrConflict
	}
	latest, e := sc.Queries().CatalogGetLatestTemplateVersion(ctx, org, set.ID)
	if e != nil {
		return Template{}, e
	}
	version, e := sc.Queries().CatalogCreateTemplateVersion(ctx, db.AppTemplateVersion{ID: pgtype.UUID{Bytes: uuid.New(), Valid: true}, OrgID: org, SetID: set.ID, VersionNo: latest.VersionNo + 1, LayoutSchema: in.LayoutSchema})
	if e != nil {
		return Template{}, e
	}
	for _, slot := range in.Slots {
		regions, _ := textJSON(slot.Regions, `{"placements":[]}`)
		color := pgtype.Text{}
		if slot.ColorCode != nil {
			color = pgtype.Text{String: strings.TrimSpace(*slot.ColorCode), Valid: true}
		}
		if _, e = sc.Queries().CatalogCreateTemplateSlot(ctx, db.AppTemplateSlot{ID: pgtype.UUID{Bytes: uuid.New(), Valid: true}, OrgID: org, TemplateVersionID: version.ID, SlotKey: strings.TrimSpace(slot.SlotKey), Kind: slot.Kind, ColorCode: color, SortNo: slot.SortNo, BaseAssetID: pgtype.UUID{Bytes: slot.BaseAssetID, Valid: true}, Regions: regions}); e != nil {
			return Template{}, e
		}
	}
	if e = sc.Audit(ctx, "catalog.template.version.create", "template_set", id, nil); e != nil {
		return Template{}, e
	}
	return templateOutput(ctx, sc.Queries(), set)
}

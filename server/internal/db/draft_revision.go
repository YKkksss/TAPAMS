package db

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

type DraftOverride struct {
	OriginPrice string `json:"origin_price,omitempty"`
	Price       string `json:"price,omitempty"`
	PriceTHB    string `json:"price_thb,omitempty"`
	Stock       *int   `json:"stock,omitempty"`
}

// 仅保存稿件自己的表单值；不作为可直发的妙手请求。
type DraftSettings struct {
	Category   string                     `json:"category_id"`
	Package    map[string]float64         `json:"package"`
	Attributes map[string]json.RawMessage `json:"attributes"`
}
type DraftRevision struct {
	ShopEdits   DraftShopEdits           `json:"shop_edits,omitempty"`
	Order       *PictureOrder            `json:"picture_order,omitempty"`
	Layout      *PictureLayout           `json:"picture_layout,omitempty"`
	Images      []DraftImage             `json:"images,omitempty"`
	SKUCovers   map[string]uuid.UUID     `json:"sku_covers,omitempty"`
	ChartCover  *uuid.UUID               `json:"chart_cover,omitempty"`
	Settings    *DraftSettings           `json:"settings,omitempty"`
	ID          uuid.UUID                `json:"id"`
	Request     uuid.UUID                `json:"request_id"`
	Previous    int                      `json:"previous"`
	Title       string                   `json:"title_th"`
	Description string                   `json:"description_th"`
	Weight      int                      `json:"weight_g"`
	Cover       uuid.UUID                `json:"cover"`
	Overrides   map[string]DraftOverride `json:"overrides"`
}

var listingAmount = regexp.MustCompile(`^[0-9]{1,10}(\.[0-9]{1,4})?$`)

func (r DraftRevision) valid() bool {
	if r.ID == uuid.Nil || r.Request == uuid.Nil || r.Previous < 1 || r.Previous > 100000 || r.Weight < 1 || r.Weight > 100000 ||
		utf8.RuneCountInString(r.Title) > 255 || strings.TrimSpace(r.Description) == "" || utf8.RuneCountInString(r.Description) > 10000 {
		return false
	}
	if p := r.Settings; p != nil {
		if len(p.Category) > 32 {
			return false
		}
		for key, n := range p.Package {
			if (key != "packageLength" && key != "packageWidth" && key != "packageHeight") || n <= 0 || n > 1000 {
				return false
			}
		}
		for k, v := range p.Attributes {
			if (k != "miaoshou" && k != "miaoshou_metadata" && k != "pending_tk") || len(v) == 0 || v[0] != '{' {
				return false
			}
		}
	}
	return validOverrides(r.Overrides)
}

func validOverrides(overrides map[string]DraftOverride) bool {
	for _, v := range overrides {
		if v.OriginPrice != "" && (!listingAmount.MatchString(v.OriginPrice) || strings.Trim(v.OriginPrice, "0.") == "") {
			return false
		}
		if v.PriceTHB != "" && !ValidTHB(v.PriceTHB) {
			return false
		}
		if v.Price != "" && (!listingAmount.MatchString(v.Price) || strings.Trim(v.Price, "0.") == "") {
			return false
		}
		if v.Stock != nil && (*v.Stock < 0 || *v.Stock > 99999999) {
			return false
		}
	}
	return true
}

// 初稿不变。按稿号和递增版本追加不可变的编辑记录，复用批次唯一键处理并发与同请求重试。
func (q *Queries) SaveRevision(ctx context.Context, org, member uuid.UUID, r DraftRevision) error {
	if !r.valid() {
		return pgx.ErrNoRows
	}
	raw, err := json.Marshal(r)
	if err != nil {
		return err
	}
	sum := sha256.Sum256(raw)
	prefix := "revision:" + r.ID.String() + ":"
	key := prefix + strconv.Itoa(r.Previous+1)
	var saved uuid.UUID
	err = q.db.QueryRow(ctx, `SELECT id FROM app.batches WHERE org_id=$1 AND request_key=$2 AND request_hash=$3`, org, key, sum[:]).Scan(&saved)
	if err == nil {
		return nil
	}
	if err != pgx.ErrNoRows {
		return err
	}
	var rows []byte
	err = q.db.QueryRow(ctx, `SELECT s.result FROM app.products p
 JOIN app.steps s ON s.org_id=p.org_id AND s.batch_id=p.batch_id AND s.step_key='draft'
 WHERE p.org_id=$1 AND p.id=$2 AND p.state='draft' AND p.frozen_at IS NULL
 AND ($3::int=1 OR EXISTS(SELECT 1 FROM app.batches WHERE org_id=$1 AND request_key=$4))
 AND ($5::uuid IS NOT NULL)
 AND NOT EXISTS(SELECT 1 FROM app.collect_box_items WHERE org_id=$1 AND draft_id=$2 AND state<>'failed')`, org, r.ID, r.Previous, prefix+strconv.Itoa(r.Previous), r.Cover).Scan(&rows)
	if err != nil {
		return err
	}
	if len(r.Images) == 0 {
		var exists bool
		if err := q.db.QueryRow(ctx, "SELECT EXISTS(SELECT 1 FROM app.product_images WHERE org_id=$1 AND product_id=$2 AND kind='main' AND asset_id=$3)", org, r.ID, r.Cover).Scan(&exists); err != nil {
			return err
		}
		if !exists || r.ChartCover != nil || len(r.SKUCovers) > 0 || r.Layout != nil {
			return pgx.ErrNoRows
		}
	} else {
		if !r.validPictures() {
			return pgx.ErrNoRows
		}
		var matches bool
		err = q.db.QueryRow(ctx, `SELECT count(*)=jsonb_array_length($3::jsonb->'images') AND count(*)=(SELECT count(*) FROM app.product_images WHERE org_id=$1 AND product_id=$2)
		FROM jsonb_array_elements($3::jsonb->'images') WITH ORDINALITY AS im(rowdata,n)
		JOIN app.product_images i ON i.org_id=$1 AND i.product_id=$2 AND i.sort_no=im.n-1
		 AND i.slot_id=(rowdata->>'slot_id')::uuid AND i.kind=rowdata->>'kind' AND coalesce(i.color_code,'')=rowdata->>'color_code'
		JOIN app.assets a ON a.org_id=i.org_id AND a.id=(rowdata->>'asset_id')::uuid AND a.kind=i.kind
		 AND (a.id=i.asset_id AND rowdata->'transform'=i.transform
		   OR EXISTS (SELECT 1 FROM app.batches prior WHERE prior.org_id=i.org_id
		     AND prior.request_key LIKE 'revision:'||i.product_id::text||':%'
		     AND prior.selection->'images'->(i.sort_no::int)=rowdata)
		   OR (EXISTS (SELECT 1 FROM app.asset_requests req WHERE req.org_id=i.org_id AND req.asset_id=a.id
		     AND req.operation='asset.upload' AND req.request_key LIKE 'rerender-'||i.product_id::text||'-'||i.sort_no::text||'-%')
		     AND coalesce(i.transform->>'size_chart','false')='false'
		     AND coalesce(rowdata->'transform'->>'size_chart','false')='false'
		     AND jsonb_array_length(rowdata->'transform'->'placements')>0))
		 AND a.state='ready' AND a.size_bytes<2000000 AND a.width_px>0 AND a.height_px>0
		 AND a.mime_type IN ('image/png','image/jpeg','image/webp','image/avif')
		 AND ((a.kind='detail' AND NOT coalesce(($3::jsonb->'picture_layout'->'main') ? a.id::text,false)
		       AND NOT EXISTS (SELECT 1 FROM jsonb_each_text($3::jsonb->'sku_covers') v WHERE v.value=a.id::text))
		      OR (a.width_px=1000 AND a.height_px=1000))
		 AND a.dpi_x BETWEEN 72 AND 150 AND a.dpi_y BETWEEN 72 AND 150`, org, r.ID, raw).Scan(&matches)
		if err != nil {
			return err
		}
		if !matches {
			return pgx.ErrNoRows
		}
	}
	if r.Order != nil {
		var source, snapshot []byte
		var initial Draft
		err := q.db.QueryRow(ctx, `SELECT b.selection,s.input FROM app.batches b
 JOIN app.steps s ON s.org_id=b.org_id AND s.batch_id=b.id AND s.step_key='draft'
 WHERE b.org_id=$1 AND b.id=$2`, org, r.ID).Scan(&source, &snapshot)
		if err != nil {
			return err
		}
		if json.Unmarshal(source, &initial) != nil || !r.Order.valid(initial, snapshot) ||
			len(r.Order.Detail) > 0 && (r.Layout != nil || r.ChartCover != nil) {
			return pgx.ErrNoRows
		}
	}
	var skus []struct {
		SKU string `json:"sku"`
	}
	if json.Unmarshal(rows, &skus) != nil {
		return pgx.ErrNoRows
	}
	valid := map[string]bool{}
	for _, sku := range skus {
		valid[sku.SKU] = true
	}
	for sku := range r.Overrides {
		if !valid[sku] {
			return pgx.ErrNoRows
		}
	}
	if len(r.ShopEdits) > 0 {
		page, err := q.DraftPage(ctx, org, r.ID, r.Previous, 1, 0)
		if err != nil {
			return err
		}
		var original struct {
			Link *ShopLink `json:"shop_product"`
		}
		if len(page) != 1 || json.Unmarshal(page[0], &original) != nil || !r.ShopEdits.validFor(original.Link, valid) {
			return pgx.ErrNoRows
		}
	}
	tag, err := q.db.Exec(ctx, `INSERT INTO app.batches(id,org_id,kind,request_key,request_hash,created_by,selection,state,finished_at)
 VALUES(gen_random_uuid(),$1,'compose',$2,$3,$4,$5,'succeeded',now()) ON CONFLICT(org_id,request_key) DO NOTHING`, org, key, sum[:], member, raw)
	if err != nil {
		return err
	}
	if tag.RowsAffected() != 1 {
		return pgx.ErrNoRows
	}
	return nil
}

// 目标只引用已保存方案和已授权的字典范围，客户端不能提交组装后的入箱参数。
type DeliverySelection struct {
	CatalogRevision int      `json:"catalog_revision"`
	Scheme          string   `json:"scheme,omitempty"`
	DictionaryShops []string `json:"dictionary_shops"`
	SalesRef        string   `json:"sales_ref,omitempty"`
}

type DraftTarget struct {
	Reservation uuid.UUID          `json:"-"` // 仅后台领取时设置，排除自己已锁定的入箱记录。
	Delivery    *DeliverySelection `json:"delivery,omitempty"`
	Draft       uuid.UUID          `json:"draft_id"`
	Shop        uuid.UUID          `json:"shop_id"`
	Revision    int                `json:"revision"`
	Price       string             `json:"price,omitempty"`
	PriceTHB    string             `json:"price_thb,omitempty"`
	Stock       *int               `json:"stock,omitempty"`
	Rate        string             `json:"cny_thb_rate,omitempty"`
	Expected    string             `json:"expected_digest,omitempty"`
}
type DraftAssessment struct {
	Plan   *ShopProduct    `json:"-"`
	Config json.RawMessage `json:"-"`
	DraftTarget
	Digest   string         `json:"digest,omitempty"`
	Reasons  []string       `json:"reasons"`
	Findings []DraftFinding `json:"findings,omitempty"`
}

// DraftFinding 是预检返回给工作台的稳定字段问题，前端据此定位修正入口。
type DraftFinding struct {
	Code    string `json:"code"`
	Path    string `json:"path"`
	Message string `json:"message"`
}

// 仅读取本组织快照、审核和资产状态，不产生任务或签发下载链接。
func (q *Queries) PreflightDraft(ctx context.Context, org uuid.UUID, t DraftTarget, shops ...ShopRow) (DraftAssessment, error) {
	return q.preflightDraft(ctx, org, t, nil, nil, shops...)
}

// 仅由服务端完成店铺、方案、稿件和字典的匹配后调用。
func (q *Queries) PreflightDelivery(ctx context.Context, org uuid.UUID, t DraftTarget, shop ShopRow, p ShopProduct, config json.RawMessage) (DraftAssessment, error) {
	if t.Delivery == nil || shop.ID != t.Shop || p.Shop != shop.ExternalShopID || t.Delivery.Scheme != p.Scheme || !p.valid(false) || len(config) == 0 {
		return DraftAssessment{}, pgx.ErrNoRows
	}
	return q.preflightDraft(ctx, org, t, &p, config, shop)
}

func (q *Queries) preflightDraft(ctx context.Context, org uuid.UUID, t DraftTarget, plan *ShopProduct, prepared json.RawMessage, shops ...ShopRow) (DraftAssessment, error) {
	var shop ShopRow
	if len(shops) == 1 {
		shop = shops[0]
	}
	out := DraftAssessment{DraftTarget: t, Reasons: []string{}, Findings: []DraftFinding{}}
	if t.Draft == uuid.Nil || t.Shop == uuid.Nil || t.Revision < 1 || (t.Delivery != nil) != (plan != nil) {
		out.Reasons = append(out.Reasons, "INVALID_TARGET")
		out.Findings = append(out.Findings, DraftFinding{Code: "INVALID_TARGET", Path: "target", Message: "稿件、店铺和修订号必须有效"})
		return out, nil
	}
	var current int
	var approved, assets, duplicate, skuPictures bool
	var title, description string
	var config json.RawMessage
	var skuCount, mainCount, detailCount int
	err := q.db.QueryRow(ctx, `SELECT
 coalesce((SELECT max((b.selection->>'previous')::int+1) FROM app.batches b
 WHERE b.org_id=$1 AND b.request_key LIKE 'revision:'||p.id::text||':%'),1),
 p.state='draft' AND p.frozen_at IS NULL AND pc.retired_at IS NULL AND dv.state='approved' AND r.decision='approve' AND d.origin IN ('uploaded','generated','extracted'),
			EXISTS(SELECT 1 FROM app.product_skus ps WHERE ps.org_id=$1 AND ps.product_id=p.id)
 AND NOT EXISTS(SELECT 1 FROM app.product_images i LEFT JOIN app.assets a ON a.org_id=i.org_id AND a.id=coalesce((rev.selection->'images'->(i.sort_no::int)->>'asset_id')::uuid,i.asset_id)
			 WHERE i.org_id=$1 AND i.product_id=p.id AND (i.kind NOT IN ('main','sku','detail') OR a.id IS NULL OR a.state<>'ready' OR a.kind<>i.kind OR a.size_bytes>=2000000 OR
			 a.mime_type NOT IN ('image/png','image/jpeg','image/webp','image/avif') OR
				 coalesce(a.width_px,0)<=0 OR coalesce(a.height_px,0)<=0 OR coalesce(a.dpi_x,0) NOT BETWEEN 72 AND 150 OR coalesce(a.dpi_y,0) NOT BETWEEN 72 AND 150 OR
                 (i.kind<>'detail' AND (a.width_px<>1000 OR a.height_px<>1000)))),
 EXISTS(SELECT 1 FROM app.collect_box_items b WHERE b.org_id=$1 AND b.draft_id=p.id AND b.shop_id=$3 AND b.state<>'failed' AND b.id<>$5),
	 coalesce(rev.selection->>'title_th',p.title_th),
	 coalesce(rev.selection->>'description_th',base.selection->>'description_th',''),
     coalesce(rev.selection->'settings'->'attributes',s.input->'style'->'attributes','{}'::jsonb),
 (SELECT count(*) FROM app.product_skus ps2 WHERE ps2.org_id=$1 AND ps2.product_id=p.id),
 coalesce(jsonb_array_length(rev.selection->'picture_layout'->'main'),
   (SELECT count(*) FROM app.product_images i2 WHERE i2.org_id=$1 AND i2.product_id=p.id AND i2.kind='main')),
 coalesce(jsonb_array_length(rev.selection->'picture_layout'->'detail'),
   (SELECT count(*) FROM app.product_images i3 WHERE i3.org_id=$1 AND i3.product_id=p.id AND i3.kind='detail')),
 rev.selection->'picture_layout' IS NULL OR NOT EXISTS (
   SELECT 1 FROM jsonb_array_elements(s.result) sku WHERE NOT coalesce((rev.selection->'sku_covers') ? (sku->>'color_code'),false))
 FROM app.products p
 JOIN app.batches base ON base.org_id=p.org_id AND base.id=p.batch_id
 JOIN app.steps s ON s.org_id=p.org_id AND s.batch_id=p.batch_id AND s.step_key='draft'
 LEFT JOIN LATERAL (
   SELECT x.selection
   FROM app.batches x
   WHERE x.org_id=p.org_id AND x.request_key LIKE 'revision:'||p.id::text||':%'
   ORDER BY (x.selection->>'previous')::int DESC
   LIMIT 1
 ) rev ON true
 JOIN app.print_codes pc ON pc.org_id=p.org_id AND pc.id=p.print_code_id
 JOIN app.reviews r ON r.org_id=p.org_id AND r.id=pc.review_id AND r.design_version_id=pc.design_version_id
 JOIN app.design_versions dv ON dv.org_id=p.org_id AND dv.id=pc.design_version_id
 JOIN app.designs d ON d.org_id=p.org_id AND d.id=dv.design_id
  WHERE p.org_id=$1 AND p.id=$2 AND ($4::boolean OR base.selection->'shop_product' IS NULL OR base.selection#>>'{shop_product,shop}'=(SELECT external_shop_id FROM app.shops WHERE org_id=$1 AND id=$3))`, org, t.Draft, t.Shop, plan != nil, t.Reservation).Scan(&current, &approved, &assets, &duplicate, &title, &description, &config, &skuCount, &mainCount, &detailCount, &skuPictures)
	if err == pgx.ErrNoRows {
		out.Reasons = append(out.Reasons, "DRAFT_MISSING")
		out.Findings = append(out.Findings, DraftFinding{"DRAFT_MISSING", "draft", "发布稿不存在或不可访问"})
		return out, nil
	}
	if err != nil {
		return out, err
	}
	add := func(code, path, message string) {
		out.Reasons = append(out.Reasons, code)
		out.Findings = append(out.Findings, DraftFinding{Code: code, Path: path, Message: message})
	}
	if plan != nil {
		out.Plan, config = plan, prepared
	}
	out.Config = config
	out.checkConfiguration(org, shop, config)
	if current != t.Revision {
		add("STALE_REVISION", "revision", "稿件版本已变化，请重新加载")
	}
	if !approved {
		add("DESIGN_OR_DRAFT_LOCKED", "design", "印花或稿件尚未审核通过")
	}
	if !assets {
		add("INVALID_ASSETS", "images", "存在缺失、未就绪或不符合用途的图片")
	}
	if !skuPictures {
		add("MISSING_SKU_IMAGE", "sku_covers", "请为每种在售颜色选择一张本稿同色成品图")
	}
	if duplicate {
		add("DUPLICATE", "target", "该稿件与店铺已有创建记录或待核实结果")
	}
	if strings.TrimSpace(title) == "" || utf8.RuneCountInString(title) < 25 || utf8.RuneCountInString(title) > 255 {
		add("TITLE_INVALID", "title_th", "泰语标题须为 25～255 个字符")
	}
	if strings.TrimSpace(description) == "" || utf8.RuneCountInString(description) > 10000 {
		add("DESCRIPTION_INVALID", "description_th", "商品描述不能为空且不得超过 10000 个字符")
	}
	if skuCount < 1 {
		add("NO_SKU", "skus", "至少需要一条可售 SKU")
	}
	if mainCount < 1 || mainCount > 9 {
		add("MAIN_IMAGE_COUNT", "images.main", "主图必须为 1～9 张")
	}
	if detailCount < 1 {
		add("NO_DETAIL_IMAGE", "images.detail", "至少需要一张详情图")
	}
	return out, nil
}

// 对比实际刊登内容，忽略字典抓取时间。保留原始数字精度，不改写稿件或店铺方案。
func ListingContent(raw json.RawMessage) (json.RawMessage, error) {
	var config, meta map[string]json.RawMessage
	if err := json.Unmarshal(raw, &config); err != nil {
		return nil, err
	}
	if data, ok := config["miaoshou_metadata"]; ok {
		if err := json.Unmarshal(data, &meta); err != nil {
			return nil, err
		}
		delete(meta, "fetched_at")
		delete(meta, "dictionary_times")
		encoded, err := json.Marshal(meta)
		if err != nil {
			return nil, err
		}
		config["miaoshou_metadata"] = encoded
	}
	return json.Marshal(config)
}

func (out *DraftAssessment) checkConfiguration(org uuid.UUID, shop ShopRow, raw json.RawMessage) {
	add := func(code, path, message string) {
		out.Reasons = append(out.Reasons, code)
		out.Findings = append(out.Findings, DraftFinding{code, path, message})
	}
	if out.PriceTHB != "" && (!ValidTHB(out.PriceTHB) || out.Price != "" || out.Rate != "") {
		add("PRICE_INVALID", "price_thb", "请单独填写泰铢税前售价，最多两位小数")
	}
	if out.Price != "" && (!listingAmount.MatchString(out.Price) || strings.Trim(out.Price, "0.") == "") {
		add("PRICE_INVALID", "price", "本店售价无效")
	}
	if out.Stock != nil && (*out.Stock < 0 || *out.Stock > 99999999) {
		add("STOCK_INVALID", "stock", "本店库存无效")
	}
	var attrs struct {
		Pending json.RawMessage `json:"pending_tk"`
		Meta    struct {
			Version    int               `json:"version"`
			CID        string            `json:"cid"`
			Site       string            `json:"site"`
			Warehouses map[string]string `json:"warehouses"`
		} `json:"miaoshou_metadata"`
		Config struct {
			CID      string `json:"cid"`
			Delivery string `json:"deliveryOptionSetType"`
			Shops    []struct {
				ID   json.Number `json:"shopId"`
				Site string      `json:"site"`
			} `json:"collectBoxDetailShopList"`
		} `json:"miaoshou"`
	}
	if shop.ID == uuid.Nil {
		return
	}
	meta := &attrs.Meta
	if json.Unmarshal(raw, &attrs) != nil || len(attrs.Pending) > 0 || meta.Version != 2 || meta.Site != "TH" || meta.CID == "" || meta.CID != attrs.Config.CID {
		add("RULES_STALE", "settings.category", "稿内类目、站点或发布配置不完整，请修正本稿")
	}
	n := 0
	for _, v := range attrs.Config.Shops {
		if v.ID.String() == shop.ExternalShopID && v.Site == "TH" {
			n++
		}
	}
	if n != 1 || strings.TrimSpace(meta.Warehouses[shop.ExternalShopID]) == "" || attrs.Config.Delivery != "default" {
		add("SHOP_CONFIG", "settings.shop", "检查本店仓库、品牌配置与配送方式")
	}
	// 每个目标独立成组，摘要只用于发现变更，不替代实时授权。
	target := out.DraftTarget
	target.Expected = ""
	content, err := ListingContent(raw)
	if err != nil {
		add("RULES_STALE", "settings", "配置无法读取")
		return
	}
	payload, err := json.Marshal([]interface{}{"single-th-v1", org, target, shop.ExternalShopID, shop.RowVersion, content})
	if err != nil {
		add("RULES_STALE", "settings", "配置无法读取")
		return
	}
	sum := sha256.Sum256(payload)
	out.Digest = hex.EncodeToString(sum[:])
	if out.Expected != "" && out.Expected != out.Digest {
		add("STALE_DIGEST", "target", "预检条件发生变化，请重新确认")
	}
}
func (r DraftRevision) validPictures() bool {
	if len(r.Images) > 300 {
		return false
	}
	if r.Layout != nil {
		_, ok := r.SelectedPictures()
		return ok
	}
	main, chart := false, r.ChartCover == nil
	colors := map[string]bool{}
	for _, image := range r.Images {
		if image.Asset == uuid.Nil || image.Slot == uuid.Nil || len(image.Transform) == 0 || image.Transform[0] != '{' {
			return false
		}
		switch image.Kind {
		case "main":
			main = main || image.Asset == r.Cover
		case "sku":
			if r.SKUCovers[image.Color] == image.Asset {
				colors[image.Color] = true
			}
		case "detail":
			chart = chart || (r.ChartCover != nil && image.Asset == *r.ChartCover)
		default:
			return false
		}
	}
	return main && chart && len(colors) == len(r.SKUCovers)
}

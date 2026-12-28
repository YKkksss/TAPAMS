package db

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"strings"
	"unicode/utf8"
)

func (q *Queries) RecordImageDensity(ctx context.Context, org, id uuid.UUID, x, y int) error {
	_, e := q.db.Exec(ctx, `UPDATE app.assets SET dpi_x=$3::int,dpi_y=$4::int WHERE org_id=$1 AND id=$2 AND state='ready'`, org, id, x, y)
	return e
}

type DraftImage struct {
	Slot      uuid.UUID       `json:"slot_id"`
	Asset     uuid.UUID       `json:"asset_id"`
	Kind      string          `json:"kind"`
	Color     string          `json:"color_code"`
	Transform json.RawMessage `json:"transform"`
}
type DraftProductDetail struct {
	Title       string      `json:"title"`
	Description string      `json:"description"`
	AssetIDs    []uuid.UUID `json:"asset_ids"`
}
type DraftSizeRow struct {
	Size   string `json:"size"`
	Chest  string `json:"chest"`
	Length string `json:"length"`
}
type DraftSizeChart struct {
	Asset *uuid.UUID     `json:"asset_id,omitempty"`
	Rows  []DraftSizeRow `json:"rows"`
}
type Draft struct {
	Order         *PictureOrder       `json:"picture_order,omitempty"`
	ShopProduct   *ShopLink           `json:"shop_product,omitempty"`
	ID            uuid.UUID           `json:"id"`
	Style         uuid.UUID           `json:"style_version_id"`
	Template      uuid.UUID           `json:"template_version_id"`
	Design        uuid.UUID           `json:"version_id"`
	Code          string              `json:"print_code"`
	Title         string              `json:"title_th"`
	Description   string              `json:"description_th"`
	ProductDetail *DraftProductDetail `json:"product_detail,omitempty"`
	SizeChart     *DraftSizeChart     `json:"size_chart,omitempty"`
	Colors        []string            `json:"colors"`
	Images        []DraftImage        `json:"images"`
	// 原素材不变，发布时仅为公共详情图和尺码图选用缩小副本。
	PublishCopies map[uuid.UUID]uuid.UUID `json:"publish_copies,omitempty"`
}

func (q *Queries) SaveDraft(ctx context.Context, org, member uuid.UUID, d Draft) error {
	if d.ID == uuid.Nil || len(d.Images) == 0 || len(d.Images) > 300 || len(d.Colors) == 0 || len(d.Colors) > 100 || utf8.RuneCountInString(d.Title) > 255 || strings.TrimSpace(d.Description) == "" || utf8.RuneCountInString(d.Description) > 10000 {
		return pgx.ErrNoRows
	}
	if d.ProductDetail != nil && (utf8.RuneCountInString(d.ProductDetail.Title) > 500 || utf8.RuneCountInString(d.ProductDetail.Description) > 10000 || len(d.ProductDetail.AssetIDs) > 30) {
		return pgx.ErrNoRows
	}
	if d.SizeChart != nil && len(d.SizeChart.Rows) > 50 {
		return pgx.ErrNoRows
	}
	if len(d.PublishCopies) > 0 {
		if err := q.validatePublishCopies(ctx, org, d); err != nil {
			return err
		}
	}
	raw, e := json.Marshal(d)
	if e != nil {
		return e
	}
	sum := sha256.Sum256(raw)
	key := "draft:" + d.ID.String()
	// 批次按稿号幂等，重复提交只允许相同内容。
	tag, e := q.db.Exec(ctx, `INSERT INTO app.batches(id,org_id,kind,request_key,request_hash,created_by,selection,state,finished_at)
 VALUES($1,$2,'compose',$3,$4,$5,$6,'succeeded',now()) ON CONFLICT(org_id,request_key) DO NOTHING`, d.ID, org, key, sum[:], member, raw)
	if e != nil {
		return e
	}
	if tag.RowsAffected() == 0 {
		var id uuid.UUID
		return q.db.QueryRow(ctx, `SELECT id FROM app.batches WHERE org_id=$1 AND request_key=$2 AND request_hash=$3`, org, key, sum[:]).Scan(&id)
	}
	var printID, styleID uuid.UUID
	var snapshot json.RawMessage
	var mode string
	e = q.db.QueryRow(ctx, `SELECT pc.id,sv.style_id,v.face_mode,jsonb_build_object('name',s.name,'style_code',s.style_code,'style',to_jsonb(sv)||jsonb_build_object('price',pricing.amount,'base_price',sv.price),'template_name',ts.name,'template_version',tv.version_no)
 FROM app.style_versions sv JOIN app.styles s ON s.org_id=sv.org_id AND s.id=sv.style_id
 JOIN app.template_sets ts ON ts.org_id=s.org_id AND ts.style_id=s.id
 JOIN app.template_versions tv ON tv.org_id=ts.org_id AND tv.set_id=ts.id
 LEFT JOIN LATERAL (SELECT sv.attributes->'template_prices'->(v.id::text) AS rule
   FROM app.template_versions v WHERE v.org_id=tv.org_id AND v.set_id=tv.set_id
   AND (sv.attributes->'template_prices') ? (v.id::text) ORDER BY v.version_no DESC LIMIT 1) r ON true
 CROSS JOIN LATERAL (SELECT CASE r.rule->>'mode'
   WHEN 'fixed' THEN (r.rule->>'amount')::numeric(18,4)
   WHEN 'delta' THEN sv.price+(r.rule->>'amount')::numeric(18,4)
   ELSE sv.price END AS amount) pricing
 JOIN app.print_codes pc ON pc.org_id=s.org_id AND pc.design_version_id=$4 AND pc.code=$5
 JOIN app.design_versions v ON v.org_id=pc.org_id AND v.id=pc.design_version_id
 JOIN app.designs d ON d.org_id=v.org_id AND d.id=v.design_id
 WHERE s.org_id=$1 AND sv.id=$2 AND tv.id=$3 AND s.archived_at IS NULL AND ts.archived_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM app.template_versions n WHERE n.org_id=tv.org_id AND n.set_id=tv.set_id AND n.version_no>tv.version_no)
  AND pricing.amount>0 AND pc.retired_at IS NULL AND v.state='approved' AND d.origin IN ('uploaded','generated','extracted') FOR SHARE OF sv,tv,pc,v`, org, d.Style, d.Template, d.Design, d.Code).Scan(&printID, &styleID, &mode, &snapshot)
	if e != nil {
		return e
	}
	var sizes []string
	if link := d.ShopProduct; link != nil {
		catalog, err := q.ShopCatalog(ctx, org, styleID, link.Revision)
		if err != nil {
			return err
		}
		snapshot, sizes, e = catalog.snapshot(snapshot, d)
		if e != nil {
			return e
		}
	}
	if d.Order != nil && !d.Order.valid(d, snapshot) {
		return pgx.ErrNoRows
	}
	_, e = q.db.Exec(ctx, `INSERT INTO app.title_rules(id,org_id,rule_key,version_no,locale,phrases,patterns,restrictions)
 VALUES(gen_random_uuid(),$1,'pod-th',1,'th-TH','[]','["type design style code"]','{}') ON CONFLICT DO NOTHING`, org)
	if e != nil {
		return e
	}
	_, e = q.db.Exec(ctx, `INSERT INTO app.products(id,org_id,product_key,version_no,batch_id,style_version_id,template_version_id,print_code_id,title_rule_id,title_th,state)
 SELECT $1,$2,$1,1,$1,$3,$4,$5,id,$6,'draft' FROM app.title_rules WHERE org_id=$2 AND rule_key='pod-th' AND version_no=1`, d.ID, org, d.Style, d.Template, printID, d.Title)
	if e != nil {
		return e
	}
	colors := map[string]bool{}
	for _, color := range d.Colors {
		if color == "" || colors[color] {
			return pgx.ErrNoRows
		}
		colors[color] = true
	}
	sku := map[string]bool{}
	printed := map[string]bool{}
	kinds := map[string]bool{}
	for i, img := range d.Images {
		if img.Kind != "main" && img.Kind != "sku" && img.Kind != "detail" || len(img.Transform) == 0 || (img.Color != "" && !colors[img.Color]) {
			return pgx.ErrNoRows
		}
		kinds[img.Kind] = true
		var placement struct {
			Side                string
			Placements          []struct{ Side string }
			X, Y, Width, Height float64
		}
		if json.Unmarshal(img.Transform, &placement) != nil || (placement.Side != "front" && placement.Side != "back") ||
			(mode != "pair" && mode != placement.Side) || placement.X < 0 || placement.X > 1 || placement.Y < 0 || placement.Y > 1 ||
			placement.Width <= 0 || placement.Width > 1 || placement.Height <= 0 || placement.Height > 1 {
			return pgx.ErrNoRows
		}
		// 选色图只需每色一张，双面款在整套实贴图中核对两面，不把原样详情图算作印面。
		for _, region := range placement.Placements {
			if (region.Side != "front" && region.Side != "back") || (mode != "pair" && mode != region.Side) {
				return pgx.ErrNoRows
			}
			printed[region.Side] = true
		}
		if img.Kind == "sku" {
			if !colors[img.Color] {
				return pgx.ErrNoRows
			}
			sku[img.Color] = true
		}
		tag, e = q.db.Exec(ctx, `INSERT INTO app.product_images(id,org_id,product_id,slot_id,output_key,kind,color_code,sort_no,transform,asset_id,validation)
 SELECT gen_random_uuid(),$1,$2,t.id,$3::text,$4,NULLIF($5,''),$6,$7,a.id,jsonb_build_object('width',a.width_px,'height',a.height_px,'bytes',a.size_bytes,'dpi',a.dpi_x)
 FROM app.template_slots t JOIN app.assets a ON a.org_id=t.org_id AND a.id=$8
 WHERE t.org_id=$1 AND t.id=$9 AND t.template_version_id=$10 AND t.sort_no>=0 AND (coalesce(t.color_code,'')='' OR t.color_code=$5)
 AND a.kind=$4 AND a.mime_type IN ('image/png','image/jpeg','image/webp','image/avif') AND a.state='ready' AND a.size_bytes<2000000 AND a.width_px>0 AND a.height_px>0
  AND ($4='detail' OR (a.width_px=1000 AND a.height_px=1000))
 AND a.dpi_x BETWEEN 72 AND 150 AND a.dpi_y BETWEEN 72 AND 150`, org, d.ID, img.Asset.String(), img.Kind, img.Color, i, img.Transform, img.Asset, img.Slot, d.Template)
		if e != nil {
			return e
		}
		if tag.RowsAffected() != 1 {
			return pgx.ErrNoRows
		}
	}
	if !kinds["main"] || !kinds["detail"] || (mode == "pair" && (!printed["front"] || !printed["back"])) {
		return pgx.ErrNoRows
	}
	for color := range colors {
		if !sku[color] {
			return pgx.ErrNoRows
		}
	}
	// 多套模板共享相同生产 SKU，商品稿及图片按独立稿号保存。
	_, e = q.db.Exec(ctx, `INSERT INTO app.production_skus(id,org_id,variant_id,print_code_id,sku)
 SELECT gen_random_uuid(),org_id,id,$3,garment_code||'+@'||$4 FROM app.variants
 WHERE org_id=$1 AND style_id=$2 AND archived_at IS NULL AND color_code=ANY($5::text[]) AND ($7::text[] IS NULL OR size_code=ANY($7::text[]))
 AND NOT EXISTS(SELECT 1 FROM app.style_versions sv WHERE sv.org_id=$1 AND sv.id=$6
   AND (sv.attributes->'excluded_variants') ? (color_code||'+'||size_code)) ORDER BY id
 ON CONFLICT(org_id,variant_id,print_code_id) DO NOTHING`, org, styleID, printID, d.Code, d.Colors, d.Style, sizes)
	if e != nil {
		return e
	}
	var variants json.RawMessage
	e = q.db.QueryRow(ctx, `WITH added AS(
 INSERT INTO app.product_skus(id,org_id,product_id,production_sku_id,price,currency,sort_no)
 SELECT gen_random_uuid(),v.org_id,$2,p.id,($6::jsonb->'style'->>'price')::numeric,$6::jsonb->'style'->>'currency',row_number() OVER(ORDER BY v.color_code,v.size_code)::int
 FROM app.variants v JOIN app.production_skus p ON p.org_id=v.org_id AND p.variant_id=v.id AND p.print_code_id=$3 AND p.retired_at IS NULL
 JOIN app.style_versions sv ON sv.org_id=v.org_id AND sv.style_id=v.style_id AND sv.id=$4
 WHERE v.org_id=$1 AND v.archived_at IS NULL AND v.color_code=ANY($5::text[]) AND ($7::text[] IS NULL OR v.size_code=ANY($7::text[]))
 AND NOT coalesce((sv.attributes->'excluded_variants') ? (v.color_code||'+'||v.size_code),false)
 RETURNING production_sku_id)
 SELECT jsonb_agg(jsonb_build_object('color_code',v.color_code,'size_code',v.size_code,'sku',p.sku) ORDER BY v.color_code,v.size_code)
 FROM added JOIN app.production_skus p ON p.id=added.production_sku_id AND p.org_id=$1 JOIN app.variants v ON v.org_id=p.org_id AND v.id=p.variant_id
 HAVING count(distinct v.color_code)=cardinality($5::text[]) AND ($7::text[] IS NULL OR count(distinct v.size_code)=cardinality($7::text[]))
 AND bool_and(char_length(p.sku)<=50 AND p.sku !~ '[[:space:]]' AND p.sku=v.garment_code||'+@'||(SELECT code FROM app.print_codes WHERE id=$3 AND org_id=$1))
 AND count(*)=count(distinct p.sku)
 AND count(*)=(SELECT count(*) FROM app.variants vv JOIN app.style_versions vs ON vs.org_id=vv.org_id AND vs.style_id=vv.style_id AND vs.id=$4
 WHERE vv.org_id=$1 AND vv.archived_at IS NULL AND vv.color_code=ANY($5::text[]) AND ($7::text[] IS NULL OR vv.size_code=ANY($7::text[]))
 AND NOT coalesce((vs.attributes->'excluded_variants') ? (vv.color_code||'+'||vv.size_code),false))`, org, d.ID, printID, d.Style, d.Colors, snapshot, sizes).Scan(&variants)
	if e != nil {
		return e
	}
	_, e = q.db.Exec(ctx, `INSERT INTO app.steps(id,org_id,batch_id,step_key,kind,executor,state,input,result,progress)
 VALUES(gen_random_uuid(),$1,$2,'draft','compose','cloud','succeeded',$3,$4,100)`, org, d.ID, snapshot, variants)
	return e
}
func (q *Queries) Drafts(ctx context.Context, org uuid.UUID) ([]json.RawMessage, error) {
	return q.DraftPage(ctx, org, uuid.Nil, 0, 0, 0)
}

// RetireDraft 只在工作台隐藏发布稿，保留图片、SKU 以及历史发布记录。
func (q *Queries) RetireDraft(ctx context.Context, org, id uuid.UUID) (bool, error) {
	var hasPublications, retired bool
	err := q.db.QueryRow(ctx, `
WITH target AS (
 SELECT EXISTS(
   SELECT 1 FROM app.publications
   WHERE org_id=$1 AND product_id=$2
 ) AS has_publications
), changed AS (
 UPDATE app.products
 SET state='retired', updated_at=clock_timestamp(), row_version=row_version+1
 WHERE org_id=$1 AND id=$2 AND state <> 'retired'
 RETURNING id
)
SELECT target.has_publications, EXISTS(SELECT 1 FROM changed)
FROM target`, org, id).Scan(&hasPublications, &retired)
	if err != nil {
		return false, err
	}
	if !retired {
		return false, pgx.ErrNoRows
	}
	return hasPublications, nil
}

func (q *Queries) DraftPage(ctx context.Context, org, id uuid.UUID, revision, limit, offset int) ([]json.RawMessage, error) {
	rows, err := q.db.Query(ctx, `SELECT b.selection||coalesce(rev.selection,'{}'::jsonb)||jsonb_build_object('revision',coalesce(rev.version,1))||jsonb_build_object('base',s.input,'skus',s.result,'created_at',b.created_at,
 'current_template_id',(SELECT v.id FROM app.template_versions original
   JOIN app.template_versions v ON v.org_id=original.org_id AND v.set_id=original.set_id
   WHERE original.org_id=p.org_id AND original.id=p.template_version_id ORDER BY v.version_no DESC LIMIT 1),
 'picture_types',coalesce((SELECT jsonb_object_agg(t.id::text,
   CASE WHEN m->>'file_name' ~* '(衣架|hanger)' THEN 'hanger' ELSE m->>'kind' END)
   FROM app.template_slots t JOIN jsonb_array_elements(CASE WHEN jsonb_typeof(s.input->'style'->'attributes'->'product_materials')='array'
     THEN s.input->'style'->'attributes'->'product_materials' ELSE '[]'::jsonb END) m ON m->>'asset_id'=t.base_asset_id::text
   WHERE t.org_id=p.org_id AND t.template_version_id=(b.selection->>'template_version_id')::uuid
     AND EXISTS (SELECT 1 FROM app.product_images i WHERE i.org_id=p.org_id AND i.product_id=p.id AND i.slot_id=t.id)
     AND m->>'kind' IN ('model','blank','detail','size')),'{}'::jsonb),
 'square_details',ARRAY(SELECT a.id FROM app.product_images i JOIN app.assets a ON a.org_id=i.org_id
    AND a.id=coalesce((rev.selection->'images'->(i.sort_no::int)->>'asset_id')::uuid,i.asset_id)
    WHERE i.org_id=p.org_id AND i.product_id=p.id AND i.kind='detail' AND a.width_px=1000 AND a.height_px=1000))
 FROM app.batches b JOIN app.steps s ON s.org_id=b.org_id AND s.batch_id=b.id AND s.step_key='draft'
  JOIN app.products p ON p.org_id=b.org_id AND p.batch_id=b.id
  JOIN app.print_codes pc ON pc.org_id=p.org_id AND pc.id=p.print_code_id
  JOIN app.design_versions dv ON dv.org_id=pc.org_id AND dv.id=pc.design_version_id
  JOIN app.designs d ON d.org_id=dv.org_id AND d.id=dv.design_id
  LEFT JOIN LATERAL (
    SELECT x.selection,(x.selection->>'previous')::int+1 AS version
    FROM app.batches x WHERE x.org_id=b.org_id AND x.request_key LIKE 'revision:'||b.id::text||':%'
    AND ($3::int=0 OR (x.selection->>'previous')::int+1=$3)
    ORDER BY version DESC LIMIT 1
  ) rev ON true
  WHERE b.org_id=$1 AND b.kind='compose' AND b.request_key LIKE 'draft:%' AND d.origin IN ('uploaded','generated','extracted','ai_extraction') AND ($2::uuid='00000000-0000-0000-0000-000000000000' OR b.id=$2)
  AND p.state <> 'retired'
  AND ($3::int<=1 OR rev.version=$3)
 ORDER BY b.created_at DESC,b.id DESC LIMIT nullif($4::int,0) OFFSET $5`, org, id, revision, limit, offset)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []json.RawMessage{}
	for rows.Next() {
		var raw json.RawMessage
		if err = rows.Scan(&raw); err != nil {
			return nil, err
		}
		out = append(out, raw)
	}
	return out, rows.Err()
}

// 标题只读取本组织已审核的设计和指定款式版本，不将整份快照或图片发送给通用模型。
func (q *Queries) ListingTitleFacts(ctx context.Context, org, style, design uuid.UUID, category string) (string, error) {
	var facts string
	err := q.db.QueryRow(ctx, `SELECT json_build_object('商品',left(s.name,120),'类目',left($4::text,120),'印花面别',v.face_mode,'印花标签',left(coalesce(d.label,''),100))::text
 FROM app.style_versions sv JOIN app.styles s ON s.org_id=sv.org_id AND s.id=sv.style_id
 JOIN app.design_versions v ON v.org_id=s.org_id AND v.id=$3
 JOIN app.designs d ON d.org_id=v.org_id AND d.id=v.design_id
 JOIN app.print_codes pc ON pc.org_id=v.org_id AND pc.design_version_id=v.id
 JOIN app.reviews r ON r.org_id=v.org_id AND r.id=pc.review_id AND r.design_version_id=v.id
 WHERE sv.org_id=$1 AND sv.id=$2 AND s.archived_at IS NULL AND d.archived_at IS NULL
 AND d.origin IN ('uploaded','generated','extracted') AND pc.retired_at IS NULL AND v.state='approved' AND r.decision='approve'`, org, style, design, category).Scan(&facts)
	return facts, err
}

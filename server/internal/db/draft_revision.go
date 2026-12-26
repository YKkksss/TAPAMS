package db

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

type DraftOverride struct {
	Price string `json:"price,omitempty"`
	Stock *int   `json:"stock,omitempty"`
}

// 仅保存稿件自己的表单值；不作为可直发的妙手请求。
type DraftSettings struct {
	Category   string                     `json:"category_id"`
	Package    map[string]float64         `json:"package"`
	Attributes map[string]json.RawMessage `json:"attributes"`
}
type DraftRevision struct {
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
		strings.TrimSpace(r.Title) == "" || utf8.RuneCountInString(r.Title) > 255 || strings.TrimSpace(r.Description) == "" || utf8.RuneCountInString(r.Description) > 10000 {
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
	for _, v := range r.Overrides {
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
 AND EXISTS(SELECT 1 FROM app.product_images WHERE org_id=$1 AND product_id=$2 AND kind='main' AND asset_id=$5)
 AND NOT EXISTS(SELECT 1 FROM app.collect_box_items WHERE org_id=$1 AND draft_id=$2 AND state<>'failed')`, org, r.ID, r.Previous, prefix+strconv.Itoa(r.Previous), r.Cover).Scan(&rows)
	if err != nil {
		return err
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

type DraftTarget struct {
	Draft    uuid.UUID `json:"draft_id"`
	Shop     uuid.UUID `json:"shop_id"`
	Revision int       `json:"revision"`
}
type DraftAssessment struct {
	DraftTarget
	Reasons []string `json:"reasons"`
}

// 仅读取本组织快照、审核和资产状态，不产生任务或签发下载链接。
func (q *Queries) PreflightDraft(ctx context.Context, org uuid.UUID, t DraftTarget) (DraftAssessment, error) {
	out := DraftAssessment{DraftTarget: t, Reasons: []string{}}
	var current int
	var approved, assets, duplicate bool
	err := q.db.QueryRow(ctx, `SELECT
 coalesce((SELECT max((b.selection->>'previous')::int+1) FROM app.batches b
 WHERE b.org_id=$1 AND b.request_key LIKE 'revision:'||p.id::text||':%'),1),
 p.state='draft' AND p.frozen_at IS NULL AND pc.retired_at IS NULL AND dv.state='approved' AND r.decision='approve' AND d.origin IN ('uploaded','generated'),
 EXISTS(SELECT 1 FROM app.product_skus ps WHERE ps.org_id=$1 AND ps.product_id=p.id)
 AND NOT EXISTS(SELECT 1 FROM app.product_images i LEFT JOIN app.assets a ON a.org_id=i.org_id AND a.id=i.asset_id
 WHERE i.org_id=$1 AND i.product_id=p.id AND (a.id IS NULL OR a.state<>'ready' OR a.kind<>i.kind OR a.size_bytes>=2000000 OR
 (i.kind<>'detail' AND (a.width_px<>1000 OR a.height_px<>1000 OR a.dpi_x NOT BETWEEN 72 AND 150 OR a.dpi_y NOT BETWEEN 72 AND 150)))),
 EXISTS(SELECT 1 FROM app.collect_box_items b WHERE b.org_id=$1 AND b.draft_id=p.id AND b.shop_id=$3 AND b.state<>'failed')
 FROM app.products p
 JOIN app.print_codes pc ON pc.org_id=p.org_id AND pc.id=p.print_code_id
 JOIN app.reviews r ON r.org_id=p.org_id AND r.id=pc.review_id AND r.design_version_id=pc.design_version_id
 JOIN app.design_versions dv ON dv.org_id=p.org_id AND dv.id=pc.design_version_id
 JOIN app.designs d ON d.org_id=p.org_id AND d.id=dv.design_id
 WHERE p.org_id=$1 AND p.id=$2`, org, t.Draft, t.Shop).Scan(&current, &approved, &assets, &duplicate)
	if err == pgx.ErrNoRows {
		out.Reasons = append(out.Reasons, "DRAFT_MISSING")
		return out, nil
	}
	if err != nil {
		return out, err
	}
	if current != t.Revision {
		out.Reasons = append(out.Reasons, "STALE_REVISION")
	}
	if !approved {
		out.Reasons = append(out.Reasons, "DESIGN_OR_DRAFT_LOCKED")
	}
	if !assets {
		out.Reasons = append(out.Reasons, "INVALID_ASSETS")
	}
	if duplicate {
		out.Reasons = append(out.Reasons, "DUPLICATE")
	}
	return out, nil
}

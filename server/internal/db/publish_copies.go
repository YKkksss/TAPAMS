package db

import (
	"context"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

func (d Draft) validCopyReferences() bool {
	allowed := make(map[uuid.UUID]bool)
	if d.ProductDetail != nil {
		for _, id := range d.ProductDetail.AssetIDs {
			allowed[id] = true
		}
	}
	if d.SizeChart != nil && d.SizeChart.Asset != nil {
		allowed[*d.SizeChart.Asset] = true
	}
	for src, dst := range d.PublishCopies {
		if !allowed[src] || src == uuid.Nil || dst == uuid.Nil || src == dst {
			return false
		}
	}
	return true
}

func (q *Queries) validatePublishCopies(ctx context.Context, org uuid.UUID, d Draft) error {
	if !d.validCopyReferences() {
		return pgx.ErrNoRows
	}
	// 只接受本款素材与同组织已完成的发布图片；原图仍由采集箱的图文布局规则核对。
	var count int
	err := q.db.QueryRow(ctx, `
SELECT count(*) FROM jsonb_each_text($3::jsonb) copies
 JOIN app.assets src ON src.org_id=$1 AND src.id=copies.key::uuid
 JOIN app.assets dst ON dst.org_id=$1 AND dst.id=copies.value::uuid
 JOIN app.style_versions sv ON sv.org_id=$1 AND sv.id=$2
 WHERE src.state='ready' AND src.size_bytes>=2000000 AND src.mime_type LIKE 'image/%'
 AND sv.attributes->'product_materials' @> jsonb_build_array(jsonb_build_object('asset_id',src.id))
 AND dst.state='ready' AND dst.kind='detail' AND dst.mime_type='image/jpeg'
 AND dst.size_bytes BETWEEN 1 AND 1999999 AND dst.width_px>0 AND dst.height_px>0
 AND dst.dpi_x BETWEEN 72 AND 150 AND dst.dpi_y BETWEEN 72 AND 150`, org, d.Style, d.PublishCopies).Scan(&count)
	if err != nil {
		return err
	}
	if count != len(d.PublishCopies) {
		return pgx.ErrNoRows
	}
	return nil
}

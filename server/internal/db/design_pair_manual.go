package db

import (
	"context"

	"github.com/jackc/pgx/v5/pgtype"
)

type PairSource struct {
	SourceID, AssetID, ReferenceID pgtype.UUID
	Origin, Code                   string
	Placement, Quality             []byte
}

// 两个版本始终按正、背顺序锁定；相同配对的并发请求在查询已发编号前串行。
func (q *Queries) LockPairSource(ctx context.Context, org, version pgtype.UUID, side string) (PairSource, error) {
	return q.lockFaceSource(ctx, org, version, side, false)
}

func (q *Queries) LockPartSource(ctx context.Context, org, version pgtype.UUID, side string) (PairSource, error) {
	return q.lockFaceSource(ctx, org, version, side, true)
}

func (q *Queries) lockFaceSource(ctx context.Context, org, version pgtype.UUID, side string, allowPair bool) (PairSource, error) {
	var src PairSource
	err := q.db.QueryRow(ctx, `SELECT d.source_id,d.origin,p.code,f.art_asset_id,f.reference_image_id,f.placement,
		f.quality || jsonb_build_object('paired_from_version_id',v.id,'paired_from_print_code',p.code,'paired_from_origin',d.origin)
		FROM app.design_versions v
		JOIN app.designs d ON d.org_id=v.org_id AND d.id=v.design_id
		JOIN app.design_faces f ON f.org_id=v.org_id AND f.design_version_id=v.id AND f.side=$3
		JOIN app.assets a ON a.org_id=v.org_id AND a.id=f.art_asset_id
		JOIN app.print_codes p ON p.org_id=v.org_id AND p.design_version_id=v.id
		JOIN app.reviews r ON r.org_id=v.org_id AND r.id=p.review_id AND r.design_version_id=v.id
		WHERE v.org_id=$1 AND v.id=$2 AND (v.face_mode=$3 OR ($4 AND v.face_mode='pair')) AND v.state='approved'
		AND NOT (f.quality ? 'print_parts' OR f.quality ? 'paired_from_version_id')
		AND d.archived_at IS NULL AND d.origin IN ('uploaded','generated','extracted') AND r.decision='approve'
		AND p.retired_at IS NULL AND a.state='ready' AND jsonb_typeof(f.quality)='object'
		AND (a.kind='print_art' OR (a.kind='source' AND EXISTS(SELECT 1 FROM app.source_images si
			WHERE si.org_id=f.org_id AND si.id=f.reference_image_id AND si.asset_id=a.id)))
		FOR UPDATE OF v FOR SHARE OF p,a`, org, version, side, allowPair).
		Scan(&src.SourceID, &src.Origin, &src.Code, &src.AssetID, &src.ReferenceID, &src.Placement, &src.Quality)
	return src, err
}

func (q *Queries) FindActivePair(ctx context.Context, org, design pgtype.UUID) (pgtype.UUID, string, error) {
	var version pgtype.UUID
	var code string
	err := q.db.QueryRow(ctx, `SELECT v.id,CASE WHEN v.state='approved' AND p.retired_at IS NULL
		THEN p.code ELSE '' END FROM app.design_versions v
		JOIN app.print_codes p ON p.org_id=v.org_id AND p.design_version_id=v.id
		WHERE v.org_id=$1 AND v.design_id=$2 FOR SHARE OF v,p`, org, design).Scan(&version, &code)
	return version, code, err
}

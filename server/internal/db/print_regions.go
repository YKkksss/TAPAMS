package db

import (
	"context"
	"encoding/json"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// 与桌面工作台 presets 顺序一致。side 仍标识原图层，part 表示今后建议贴到哪里。
var PrintParts = [...]string{"前胸大图", "左胸小标", "右胸小标", "前下摆", "左前下摆", "右前下摆", "后背大图", "后领小标", "左袖", "右袖"}

func ValidPrintBox(b []int) bool {
	return len(b) == 4 && b[0] >= 0 && b[1] >= 0 && b[0] < b[2] && b[1] < b[3] && b[2] <= 1000 && b[3] <= 1000
}
func DefaultPart(side string) string {
	if side == "back" {
		return "后背大图"
	}
	return "前胸大图"
}
func PartSide(part string) string {
	for _, name := range PrintParts {
		if name == part {
			if part == "后背大图" || part == "后领小标" {
				return "back"
			}
			return "front"
		}
	}
	return ""
}

type PrintRegion struct {
	Part     string          `json:"part"`
	Group    *uuid.UUID      `json:"link_group,omitempty"`
	Position json.RawMessage `json:"position,omitempty"`
	Revision int64           `json:"revision"`
}

func (q *Queries) PrintRegions(ctx context.Context, org uuid.UUID, faces []uuid.UUID) (map[uuid.UUID]PrintRegion, error) {
	out := make(map[uuid.UUID]PrintRegion)
	if len(faces) == 0 {
		return out, nil
	}
	rows, err := q.db.Query(ctx, `SELECT face_id,part,link_group,position,row_version
 FROM app.print_regions WHERE org_id=$1 AND face_id=ANY($2::uuid[])`, org, faces)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id uuid.UUID
		var meta PrintRegion
		if err = rows.Scan(&id, &meta.Part, &meta.Group, &meta.Position, &meta.Revision); err != nil {
			return nil, err
		}
		out[id] = meta
	}
	return out, rows.Err()
}

// 按版本和印面双重校验，允许纠正已发号印花的默认部位，不修改原印面、生产组合或历史发布稿。
func (q *Queries) EditPrintRegion(ctx context.Context, org, version, face uuid.UUID, part string, unlink bool, revision int64, box []int) error {
	tag, err := q.db.Exec(ctx, `WITH target AS (
 SELECT f.id FROM app.design_faces f JOIN app.design_versions v ON v.org_id=f.org_id AND v.id=f.design_version_id
 WHERE f.org_id=$1 AND v.id=$2 AND f.id=$3 AND v.state<>'retired'
 AND NOT (f.quality ? 'print_parts' OR f.quality ? 'paired_from_version_id') FOR UPDATE OF v
 ), changed AS (
 UPDATE app.print_regions r SET part=$4,link_group=CASE WHEN $5 THEN NULL ELSE r.link_group END,
 position=CASE WHEN $7::int[] IS NULL THEN r.position ELSE jsonb_set(r.position,'{box}',to_jsonb($7::int[])) END,
 row_version=r.row_version+1,updated_at=now()
 FROM target t WHERE r.org_id=$1 AND r.face_id=t.id AND r.row_version=$6 AND ($7::int[] IS NULL OR r.position IS NOT NULL) RETURNING r.face_id
 ), added AS (
 INSERT INTO app.print_regions(org_id,face_id,part) SELECT $1,id,$4 FROM target WHERE $6::bigint=0 AND $7::int[] IS NULL
 ON CONFLICT DO NOTHING RETURNING face_id
 )
 SELECT face_id FROM changed UNION ALL SELECT face_id FROM added`, org, version, face, part, unlink, revision, box)
	if err != nil {
		return err
	}
	if tag.RowsAffected() != 1 {
		return pgx.ErrNoRows
	}
	return nil
}

package db

import (
	"context"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
)

// DesignEditState 是印花编辑前的版本状态快照。调用方已经在身份事务中，
// 这里使用 FOR UPDATE 保证面别和名称修改不会覆盖并发审核结果。
type DesignEditState struct {
	DesignID  pgtype.UUID
	VersionID pgtype.UUID
	Label     pgtype.Text
	FaceMode  string
	FaceSide  string
	FaceCount int32
	State     string
	Frozen    bool
}

func (q *Queries) GetDesignEditState(ctx context.Context, org, version pgtype.UUID) (DesignEditState, error) {
	var state DesignEditState
	err := q.db.QueryRow(ctx, `
		SELECT d.id,v.id,d.label,v.face_mode,
		       COALESCE((SELECT min(f.side) FROM app.design_faces f
			WHERE f.org_id=v.org_id AND f.design_version_id=v.id),''),
		       (SELECT count(*)::int FROM app.design_faces f
			WHERE f.org_id=v.org_id AND f.design_version_id=v.id),
		       v.state,v.frozen_at IS NOT NULL
		FROM app.design_versions v
		JOIN app.designs d ON d.org_id=v.org_id AND d.id=v.design_id
		WHERE v.org_id=$1 AND v.id=$2
		FOR UPDATE OF d,v`, org, version).
		Scan(&state.DesignID, &state.VersionID, &state.Label, &state.FaceMode, &state.FaceSide,
			&state.FaceCount, &state.State, &state.Frozen)
	return state, err
}

func (q *Queries) UpdateDesignLabel(ctx context.Context, org, design pgtype.UUID, label string) error {
	command, err := q.db.Exec(ctx, `
		UPDATE app.designs
		SET label=$3,updated_at=clock_timestamp(),row_version=row_version+1
		WHERE org_id=$1 AND id=$2`, org, design, label)
	if err != nil {
		return err
	}
	if command.RowsAffected() != 1 {
		return pgx.ErrNoRows
	}
	return nil
}

func (q *Queries) UpdateDesignVersionFaceMode(ctx context.Context, org, version pgtype.UUID, mode string) error {
	command, err := q.db.Exec(ctx, `
		UPDATE app.design_versions
		SET face_mode=$3,updated_at=clock_timestamp(),row_version=row_version+1
		WHERE org_id=$1 AND id=$2 AND state='draft' AND frozen_at IS NULL`, org, version, mode)
	if err != nil {
		return err
	}
	if command.RowsAffected() != 1 {
		return pgx.ErrNoRows
	}
	return nil
}

func (q *Queries) UpdateDesignFaceSide(ctx context.Context, org, version pgtype.UUID, side string) error {
	command, err := q.db.Exec(ctx, `
		UPDATE app.design_faces
		SET side=$3,updated_at=clock_timestamp(),row_version=row_version+1
		WHERE org_id=$1 AND design_version_id=$2`, org, version, side)
	if err != nil {
		return err
	}
	if command.RowsAffected() != 1 {
		return pgx.ErrNoRows
	}
	return nil
}

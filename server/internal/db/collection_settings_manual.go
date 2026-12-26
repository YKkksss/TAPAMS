package db

import (
	"context"

	"github.com/jackc/pgx/v5/pgtype"
)

// CollectionSettings 是组织级 EchoTik/Temu 采集原始商品数据留存策略。
type CollectionSettings struct {
	OrgID               pgtype.UUID
	EchoTikRetentionDays int32
	TemuRetentionDays    int32
	UpdatedAt            pgtype.Timestamptz
}

func (q *Queries) GetCollectionSettings(ctx context.Context, orgID pgtype.UUID) (CollectionSettings, error) {
	var out CollectionSettings
	err := q.db.QueryRow(ctx, `
		SELECT org_id, echotik_retention_days, temu_retention_days, updated_at
		FROM app.collection_settings WHERE org_id=$1`, orgID).Scan(
		&out.OrgID, &out.EchoTikRetentionDays, &out.TemuRetentionDays, &out.UpdatedAt)
	return out, err
}

func (q *Queries) UpsertCollectionSettings(ctx context.Context, orgID pgtype.UUID, echotikDays, temuDays int32) (CollectionSettings, error) {
	var out CollectionSettings
	err := q.db.QueryRow(ctx, `
		INSERT INTO app.collection_settings(org_id, echotik_retention_days, temu_retention_days, updated_at)
		VALUES($1,$2,$3,clock_timestamp())
		ON CONFLICT (org_id) DO UPDATE SET
			echotik_retention_days=EXCLUDED.echotik_retention_days,
			temu_retention_days=EXCLUDED.temu_retention_days,
			updated_at=clock_timestamp()
		RETURNING org_id, echotik_retention_days, temu_retention_days, updated_at`,
		orgID, echotikDays, temuDays).Scan(
		&out.OrgID, &out.EchoTikRetentionDays, &out.TemuRetentionDays, &out.UpdatedAt)
	return out, err
}

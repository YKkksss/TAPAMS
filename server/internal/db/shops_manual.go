package db

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

var ErrShopConflict = errors.New("店铺已存在或状态不允许")

type ShopRow struct {
	ID, IntegrationID, OrgID                                     uuid.UUID
	Platform, Site, ExternalShopID, Name, AuthState, Provider    string
	PublishEnabled                                               bool
	AuthExpiresAt, LastSyncedAt, RemovedAt, CreatedAt, UpdatedAt *time.Time
	RowVersion                                                   int64
}
type ShopWriteParams struct {
	OrgID          uuid.UUID
	IntegrationID  uuid.UUID
	Platform       string
	Site           string
	ExternalShopID string
	Name           string
}

func (q *Queries) ensureManualIntegration(ctx context.Context, org uuid.UUID) (uuid.UUID, error) {
	var id uuid.UUID
	err := q.db.QueryRow(ctx, `
		SELECT id FROM app.integrations
		WHERE org_id=$1 AND provider='manual' AND account_key='local' AND state='active'
		ORDER BY created_at LIMIT 1`, org).Scan(&id)
	if err == nil {
		return id, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return uuid.Nil, err
	}
	id = uuid.New()
	_, err = q.db.Exec(ctx, `INSERT INTO app.integrations(id,org_id,provider,account_key,credential_ref,state)
		VALUES($1,$2,'manual','local','local','active')`, id, org)
	return id, err
}

func (q *Queries) ListShops(ctx context.Context, org uuid.UUID, keyword string, includeRemoved bool) ([]ShopRow, error) {
	keyword = strings.TrimSpace(keyword)
	rows, err := q.db.Query(ctx, `
		SELECT s.id,s.org_id,s.integration_id,s.platform,s.site,s.external_shop_id,s.name,s.auth_state,coalesce(i.provider,''),coalesce(pref.publish_enabled,true),
		 s.auth_expires_at,s.last_synced_at,s.removed_at,s.created_at,s.updated_at,s.row_version
		FROM app.shops s JOIN app.integrations i ON i.org_id=s.org_id AND i.id=s.integration_id
		LEFT JOIN app.shop_preferences pref ON pref.org_id=s.org_id AND pref.shop_id=s.id
		WHERE s.org_id=$1 AND ($2 OR s.removed_at IS NULL)
		 AND ($3='' OR s.name ILIKE '%'||$3||'%' OR s.external_shop_id ILIKE '%'||$3||'%' OR s.platform ILIKE '%'||$3||'%')
		ORDER BY s.removed_at NULLS FIRST, s.updated_at DESC, s.id DESC`, org, includeRemoved, keyword)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := make([]ShopRow, 0)
	for rows.Next() {
		var v ShopRow
		if err := rows.Scan(&v.ID, &v.OrgID, &v.IntegrationID, &v.Platform, &v.Site, &v.ExternalShopID, &v.Name, &v.AuthState, &v.Provider, &v.PublishEnabled,
			&v.AuthExpiresAt, &v.LastSyncedAt, &v.RemovedAt, &v.CreatedAt, &v.UpdatedAt, &v.RowVersion); err != nil {
			return nil, err
		}
		result = append(result, v)
	}
	return result, rows.Err()
}

type SyncedShop struct {
	IntegrationID                               uuid.UUID
	Platform, Site, ExternalID, Name, AuthState string
	AuthExpiresAt, LastSyncedAt                 *time.Time
}

func (q *Queries) UpsertSyncedShops(ctx context.Context, org uuid.UUID, items []SyncedShop) (int, error) {
	count := 0
	for _, item := range items {
		if item.IntegrationID == uuid.Nil || strings.TrimSpace(item.ExternalID) == "" {
			continue
		}
		_, err := q.db.Exec(ctx, `
			INSERT INTO app.shops(id,org_id,integration_id,platform,site,external_shop_id,name,auth_state,auth_expires_at,last_synced_at)
			VALUES(gen_random_uuid(),$1,$2,$3,$4,$5,$6,CASE WHEN $7='' THEN 'unknown' ELSE $7 END,$8,coalesce($9,clock_timestamp()))
			ON CONFLICT(org_id,integration_id,platform,site,external_shop_id) DO UPDATE SET
			 name=excluded.name,auth_state=excluded.auth_state,auth_expires_at=excluded.auth_expires_at,last_synced_at=excluded.last_synced_at,updated_at=clock_timestamp(),row_version=app.shops.row_version+1`,
			org, item.IntegrationID, strings.TrimSpace(item.Platform), strings.TrimSpace(item.Site), strings.TrimSpace(item.ExternalID), strings.TrimSpace(item.Name), strings.TrimSpace(item.AuthState), item.AuthExpiresAt, item.LastSyncedAt)
		if err != nil {
			return count, err
		}
		count++
	}
	return count, nil
}

// MarkMissingSyncedShops 仅供未来具备“完整同步证明”的专用流程使用。
// 普通妙手同步不得调用它：店铺列表接口没有返回完整性标志，未返回不等于已撤销。
func (q *Queries) MarkMissingSyncedShops(ctx context.Context, org, integration uuid.UUID, platform, site string, syncedAt time.Time) error {
	_, err := q.db.Exec(ctx, `
		UPDATE app.shops
		SET auth_state='revoked', updated_at=clock_timestamp(), row_version=row_version+1
		WHERE org_id=$1 AND integration_id=$2 AND platform=$3 AND site=$4
		  AND removed_at IS NULL AND (last_synced_at IS NULL OR last_synced_at < $5)`,
		org, integration, strings.TrimSpace(platform), strings.TrimSpace(site), syncedAt)
	return err
}

func (q *Queries) CreateShop(ctx context.Context, p ShopWriteParams) (ShopRow, error) {
	if p.IntegrationID == uuid.Nil {
		var err error
		p.IntegrationID, err = q.ensureManualIntegration(ctx, p.OrgID)
		if err != nil {
			return ShopRow{}, err
		}
	}
	id := uuid.New()
	var v ShopRow
	err := q.db.QueryRow(ctx, `
		INSERT INTO app.shops(id,org_id,integration_id,platform,site,external_shop_id,name,auth_state)
		VALUES($1,$2,$3,$4,$5,$6,$7,'active')
		RETURNING id,org_id,integration_id,platform,site,external_shop_id,name,auth_state,
		 auth_expires_at,last_synced_at,removed_at,created_at,updated_at,row_version`,
		id, p.OrgID, p.IntegrationID, strings.TrimSpace(p.Platform), strings.TrimSpace(p.Site), strings.TrimSpace(p.ExternalShopID), strings.TrimSpace(p.Name)).Scan(
		&v.ID, &v.OrgID, &v.IntegrationID, &v.Platform, &v.Site, &v.ExternalShopID, &v.Name, &v.AuthState,
		&v.AuthExpiresAt, &v.LastSyncedAt, &v.RemovedAt, &v.CreatedAt, &v.UpdatedAt, &v.RowVersion)
	if err != nil {
		if strings.Contains(strings.ToLower(err.Error()), "duplicate") {
			return ShopRow{}, ErrShopConflict
		}
		return ShopRow{}, err
	}
	v.PublishEnabled = true
	return v, nil
}

func (q *Queries) UpdateShop(ctx context.Context, org, id uuid.UUID, name string, enabled bool, rowVersion int64) (ShopRow, error) {
	var v ShopRow
	err := q.db.QueryRow(ctx, `
		WITH updated AS (
			UPDATE app.shops SET name=$3,updated_at=clock_timestamp(),row_version=row_version+1
			WHERE org_id=$1 AND id=$2 AND removed_at IS NULL AND row_version=$5
			RETURNING id,org_id,integration_id,platform,site,external_shop_id,name,auth_state,
				auth_expires_at,last_synced_at,removed_at,created_at,updated_at,row_version
		), preference AS (
			INSERT INTO app.shop_preferences(org_id,shop_id,publish_enabled)
			SELECT org_id,id,$4 FROM updated
			ON CONFLICT (org_id,shop_id) DO UPDATE SET
				publish_enabled=EXCLUDED.publish_enabled,
				updated_at=clock_timestamp(),row_version=app.shop_preferences.row_version+1
			RETURNING org_id,shop_id,publish_enabled
		)
		SELECT u.id,u.org_id,u.integration_id,u.platform,u.site,u.external_shop_id,u.name,u.auth_state,
			p.publish_enabled,u.auth_expires_at,u.last_synced_at,u.removed_at,u.created_at,u.updated_at,u.row_version
		FROM updated u JOIN preference p ON p.org_id=u.org_id AND p.shop_id=u.id`,
		org, id, strings.TrimSpace(name), enabled, rowVersion).Scan(
		&v.ID, &v.OrgID, &v.IntegrationID, &v.Platform, &v.Site, &v.ExternalShopID, &v.Name, &v.AuthState, &v.PublishEnabled,
		&v.AuthExpiresAt, &v.LastSyncedAt, &v.RemovedAt, &v.CreatedAt, &v.UpdatedAt, &v.RowVersion)
	if errors.Is(err, pgx.ErrNoRows) {
		return ShopRow{}, ErrShopConflict
	}
	return v, err
}

func (q *Queries) ArchiveShop(ctx context.Context, org, id, member uuid.UUID) error {
	// removed_at 只表示本系统是否选用该店铺，不覆盖妙手返回的授权状态。
	tag, err := q.db.Exec(ctx, `UPDATE app.shops SET removed_at=clock_timestamp(),removed_by=$3,updated_at=clock_timestamp(),row_version=row_version+1
		WHERE org_id=$1 AND id=$2 AND removed_at IS NULL`, org, id, member)
	if err != nil {
		return err
	}
	if tag.RowsAffected() != 1 {
		return pgx.ErrNoRows
	}
	return nil
}

// RestoreShop 恢复店铺在本系统中的选用状态，不向妙手发起任何请求。
func (q *Queries) RestoreShop(ctx context.Context, org, id uuid.UUID) (ShopRow, error) {
	var v ShopRow
	err := q.db.QueryRow(ctx, `
		WITH restored AS (
			UPDATE app.shops SET removed_at=NULL,removed_by=NULL,updated_at=clock_timestamp(),row_version=row_version+1
			WHERE org_id=$1 AND id=$2 AND removed_at IS NOT NULL
			RETURNING id,org_id,integration_id,platform,site,external_shop_id,name,auth_state,
				auth_expires_at,last_synced_at,removed_at,created_at,updated_at,row_version
		)
		SELECT r.id,r.org_id,r.integration_id,r.platform,r.site,r.external_shop_id,r.name,r.auth_state,
			COALESCE(p.publish_enabled,true),r.auth_expires_at,r.last_synced_at,r.removed_at,r.created_at,r.updated_at,r.row_version
		FROM restored r LEFT JOIN app.shop_preferences p ON p.org_id=r.org_id AND p.shop_id=r.id`, org, id).Scan(
		&v.ID, &v.OrgID, &v.IntegrationID, &v.Platform, &v.Site, &v.ExternalShopID, &v.Name, &v.AuthState, &v.PublishEnabled,
		&v.AuthExpiresAt, &v.LastSyncedAt, &v.RemovedAt, &v.CreatedAt, &v.UpdatedAt, &v.RowVersion)
	if errors.Is(err, pgx.ErrNoRows) {
		return ShopRow{}, ErrShopConflict
	}
	return v, err
}

func ShopFromRow(v ShopRow) map[string]any {
	syncStale := v.LastSyncedAt == nil || time.Since(*v.LastSyncedAt) > 24*time.Hour
	return map[string]any{
		"id": v.ID, "platform": v.Platform, "site": v.Site, "external_shop_id": v.ExternalShopID, "name": v.Name,
		"enabled":         v.PublishEnabled && v.AuthState == "active" && v.RemovedAt == nil,
		"publish_enabled": v.PublishEnabled, "auth_state": v.AuthState, "removed": v.RemovedAt != nil, "provider": v.Provider,
		"auth_expires_at": v.AuthExpiresAt, "last_synced_at": v.LastSyncedAt, "sync_stale": syncStale, "created_at": v.CreatedAt, "updated_at": v.UpdatedAt, "row_version": v.RowVersion,
	}
}

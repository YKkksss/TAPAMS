package db

import (
	"context"

	"github.com/jackc/pgx/v5/pgtype"
)

type EchoTikStrategyRow struct {
	ID        pgtype.UUID
	Name      string
	Config    []byte
	Enabled   bool
	UpdatedAt pgtype.Timestamptz
}

type EchoTikRunRow struct {
	ID                                              pgtype.UUID
	StrategyID                                      pgtype.UUID
	Config                                          []byte
	State                                           string
	TotalCount, NewCount, SkippedCount, FailedCount int32
	LastError                                       *string
	CreatedAt, StartedAt, FinishedAt                pgtype.Timestamptz
}

type EchoTikItemRow struct {
	ID                                                                          pgtype.UUID
	ExternalProductID, ProductName, Region, CategoryKey, Keyword, Board, Status string
	FailureCount                                                                int32
	RankNo                                                                      pgtype.Int4
	Payload, Detail, ImageURLs                                                  []byte
	LastError                                                                   *string
	FirstSeenAt, LastSeenAt, CollectedAt                                        pgtype.Timestamptz
}

func (q *Queries) ListEchoTikStrategies(ctx context.Context, orgID pgtype.UUID) ([]EchoTikStrategyRow, error) {
	rows, err := q.db.Query(ctx, `SELECT id,name,config,enabled,updated_at FROM app.echotik_strategies WHERE org_id=$1 ORDER BY updated_at DESC,id`, orgID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := make([]EchoTikStrategyRow, 0)
	for rows.Next() {
		var row EchoTikStrategyRow
		if err := rows.Scan(&row.ID, &row.Name, &row.Config, &row.Enabled, &row.UpdatedAt); err != nil {
			return nil, err
		}
		result = append(result, row)
	}
	return result, rows.Err()
}

func (q *Queries) UpsertEchoTikStrategy(ctx context.Context, id, orgID, createdBy pgtype.UUID, name string, config []byte, enabled bool) (EchoTikStrategyRow, error) {
	var row EchoTikStrategyRow
	err := q.db.QueryRow(ctx, `INSERT INTO app.echotik_strategies(id,org_id,name,config,enabled,created_by)
VALUES($1,$2,$3,$4,$5,$6)
ON CONFLICT (org_id,id) DO UPDATE SET name=EXCLUDED.name,config=EXCLUDED.config,enabled=EXCLUDED.enabled,updated_at=clock_timestamp(),row_version=app.echotik_strategies.row_version+1
RETURNING id,name,config,enabled,updated_at`, id, orgID, name, config, enabled, createdBy).Scan(&row.ID, &row.Name, &row.Config, &row.Enabled, &row.UpdatedAt)
	return row, err
}

func (q *Queries) CreateEchoTikRun(ctx context.Context, id, orgID, strategyID, createdBy pgtype.UUID, config []byte) (EchoTikRunRow, error) {
	var row EchoTikRunRow
	err := q.db.QueryRow(ctx, `INSERT INTO app.echotik_collection_runs(id,org_id,strategy_id,config,state,created_by)
VALUES($1,$2,$3,$4,'queued',$5)
RETURNING id,strategy_id,config,state,total_count,new_count,skipped_count,failed_count,last_error,created_at,started_at,finished_at`, id, orgID, strategyID, config, createdBy).Scan(&row.ID, &row.StrategyID, &row.Config, &row.State, &row.TotalCount, &row.NewCount, &row.SkippedCount, &row.FailedCount, &row.LastError, &row.CreatedAt, &row.StartedAt, &row.FinishedAt)
	return row, err
}

func (q *Queries) LockEchoTikStrategy(ctx context.Context, strategyID pgtype.UUID) error {
	_, err := q.db.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtextextended($1::text, 39131))`, strategyID)
	return err
}

func (q *Queries) GetActiveEchoTikRun(ctx context.Context, orgID, strategyID pgtype.UUID) (EchoTikRunRow, error) {
	var row EchoTikRunRow
	err := q.db.QueryRow(ctx, `
		SELECT id,strategy_id,config,state,total_count,new_count,skipped_count,failed_count,last_error,created_at,started_at,finished_at
		FROM app.echotik_collection_runs
		WHERE org_id=$1 AND strategy_id=$2 AND state IN ('queued','running')
		ORDER BY created_at DESC,id DESC LIMIT 1`, orgID, strategyID).Scan(
		&row.ID, &row.StrategyID, &row.Config, &row.State, &row.TotalCount, &row.NewCount,
		&row.SkippedCount, &row.FailedCount, &row.LastError, &row.CreatedAt, &row.StartedAt, &row.FinishedAt)
	return row, err
}

func (q *Queries) UpdateEchoTikRun(ctx context.Context, orgID, id pgtype.UUID, state string, total, fresh, skipped, failed int32, lastError *string, started, finished pgtype.Timestamptz) error {
	_, err := q.db.Exec(ctx, `UPDATE app.echotik_collection_runs SET state=$3,total_count=$4,new_count=$5,skipped_count=$6,failed_count=$7,last_error=$8,started_at=COALESCE($9,started_at),finished_at=$10,updated_at=clock_timestamp(),row_version=row_version+1 WHERE org_id=$1 AND id=$2`, orgID, id, state, total, fresh, skipped, failed, lastError, started, finished)
	return err
}

func (q *Queries) UpsertEchoTikItem(ctx context.Context, id, orgID pgtype.UUID, externalID, name, region, categoryKey, keyword, board, status string, rankNo any, payload, detail, imageURLs []byte, lastError *string) (EchoTikItemRow, error) {
	var row EchoTikItemRow
	err := q.db.QueryRow(ctx, `INSERT INTO app.echotik_items(id,org_id,external_product_id,product_name,region,category_key,keyword,board,rank_no,status,payload,detail,image_urls,last_error,failure_count,collected_at)
VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,CASE WHEN $10='failed' THEN 1 ELSE 0 END,CASE WHEN $10='success' THEN clock_timestamp() ELSE NULL END)
ON CONFLICT (org_id,provider,external_product_id) DO UPDATE SET product_name=EXCLUDED.product_name,region=EXCLUDED.region,category_key=EXCLUDED.category_key,keyword=EXCLUDED.keyword,board=EXCLUDED.board,rank_no=EXCLUDED.rank_no,payload=EXCLUDED.payload,detail=CASE WHEN EXCLUDED.status='success' THEN EXCLUDED.detail ELSE app.echotik_items.detail END,image_urls=CASE WHEN EXCLUDED.status='success' THEN EXCLUDED.image_urls ELSE '[]'::jsonb END,status=EXCLUDED.status,last_error=EXCLUDED.last_error,failure_count=CASE WHEN EXCLUDED.status='failed' THEN LEAST(app.echotik_items.failure_count+1,3) ELSE 0 END,last_seen_at=clock_timestamp(),collected_at=CASE WHEN EXCLUDED.status='success' THEN clock_timestamp() ELSE app.echotik_items.collected_at END
RETURNING id,external_product_id,product_name,region,category_key,keyword,board,rank_no,status,payload,detail,image_urls,last_error,failure_count,first_seen_at,last_seen_at,collected_at`, id, orgID, externalID, name, region, categoryKey, keyword, board, rankNo, status, payload, detail, imageURLs, lastError).Scan(&row.ID, &row.ExternalProductID, &row.ProductName, &row.Region, &row.CategoryKey, &row.Keyword, &row.Board, &row.RankNo, &row.Status, &row.Payload, &row.Detail, &row.ImageURLs, &row.LastError, &row.FailureCount, &row.FirstSeenAt, &row.LastSeenAt, &row.CollectedAt)
	return row, err
}

func (q *Queries) ListEchoTikItems(ctx context.Context, orgID pgtype.UUID, limit, offset int32) ([]EchoTikItemRow, error) {
	rows, err := q.db.Query(ctx, `SELECT id,external_product_id,product_name,region,category_key,keyword,board,rank_no,status,payload,detail,image_urls,last_error,failure_count,first_seen_at,last_seen_at,collected_at FROM app.echotik_items WHERE org_id=$1 AND status='success' ORDER BY last_seen_at DESC,id DESC LIMIT $2 OFFSET $3`, orgID, limit, offset)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := make([]EchoTikItemRow, 0)
	for rows.Next() {
		var row EchoTikItemRow
		if err := rows.Scan(&row.ID, &row.ExternalProductID, &row.ProductName, &row.Region, &row.CategoryKey, &row.Keyword, &row.Board, &row.RankNo, &row.Status, &row.Payload, &row.Detail, &row.ImageURLs, &row.LastError, &row.FailureCount, &row.FirstSeenAt, &row.LastSeenAt, &row.CollectedAt); err != nil {
			return nil, err
		}
		result = append(result, row)
	}
	return result, rows.Err()
}

func (q *Queries) CountEchoTikItems(ctx context.Context, orgID pgtype.UUID) (int64, error) {
	var total int64
	err := q.db.QueryRow(ctx, `SELECT count(*) FROM app.echotik_items WHERE org_id=$1 AND status='success'`, orgID).Scan(&total)
	return total, err
}

func (q *Queries) GetEchoTikItem(ctx context.Context, orgID, id pgtype.UUID) (EchoTikItemRow, error) {
	var row EchoTikItemRow
	err := q.db.QueryRow(ctx, `SELECT id,external_product_id,product_name,region,category_key,keyword,board,rank_no,status,payload,detail,image_urls,last_error,failure_count,first_seen_at,last_seen_at,collected_at FROM app.echotik_items WHERE org_id=$1 AND id=$2`, orgID, id).Scan(&row.ID, &row.ExternalProductID, &row.ProductName, &row.Region, &row.CategoryKey, &row.Keyword, &row.Board, &row.RankNo, &row.Status, &row.Payload, &row.Detail, &row.ImageURLs, &row.LastError, &row.FailureCount, &row.FirstSeenAt, &row.LastSeenAt, &row.CollectedAt)
	return row, err
}

func (q *Queries) FindEchoTikItemByExternalID(ctx context.Context, orgID pgtype.UUID, externalID string, out *EchoTikItemRow) error {
	return q.db.QueryRow(ctx, `SELECT id,external_product_id,product_name,region,category_key,keyword,board,rank_no,status,payload,detail,image_urls,last_error,failure_count,first_seen_at,last_seen_at,collected_at FROM app.echotik_items WHERE org_id=$1 AND provider='echotik' AND external_product_id=$2`, orgID, externalID).Scan(&out.ID, &out.ExternalProductID, &out.ProductName, &out.Region, &out.CategoryKey, &out.Keyword, &out.Board, &out.RankNo, &out.Status, &out.Payload, &out.Detail, &out.ImageURLs, &out.LastError, &out.FailureCount, &out.FirstSeenAt, &out.LastSeenAt, &out.CollectedAt)
}

// UpdateEchoTikItemImages 将临时供应商图片替换为组织私有对象键。
func (q *Queries) UpdateEchoTikItemImages(ctx context.Context, orgID, id pgtype.UUID, imageURLs []byte) error {
	_, err := q.db.Exec(ctx, `UPDATE app.echotik_items SET image_urls=$3,updated_at=clock_timestamp() WHERE org_id=$1 AND id=$2`, orgID, id, imageURLs)
	return err
}

func (q *Queries) GetEchoTikRun(ctx context.Context, orgID, id pgtype.UUID, out *EchoTikRunRow) error {
	return q.db.QueryRow(ctx, `SELECT id,strategy_id,config,state,total_count,new_count,skipped_count,failed_count,last_error,created_at,started_at,finished_at FROM app.echotik_collection_runs WHERE org_id=$1 AND id=$2`, orgID, id).Scan(&out.ID, &out.StrategyID, &out.Config, &out.State, &out.TotalCount, &out.NewCount, &out.SkippedCount, &out.FailedCount, &out.LastError, &out.CreatedAt, &out.StartedAt, &out.FinishedAt)
}

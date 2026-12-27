package db

import (
	"context"

	"github.com/jackc/pgx/v5/pgtype"
)

type TemuRunRow struct {
	ID, OrgID, CreatedBy                                         pgtype.UUID
	BrowserKey, Keyword, Region, State                           string
	TargetCount, TotalCount, NewCount, SkippedCount, FailedCount int32
	LastError                                                    *string
	CreatedAt, StartedAt, FinishedAt, UpdatedAt                  pgtype.Timestamptz
}

type TemuItemRow struct {
	ID, OrgID                                                                                                      pgtype.UUID
	Platform, Channel, SourceItemID, Title, SourceURL, Region, Keyword, CollectionBoxDetailID, Status, MatchMethod string
	MatchConfidence                                                                                                *float64
	Payload, Detail, ImageURLs                                                                                     []byte
	LastError                                                                                                      *string
	FailureCount                                                                                                   int32
	FirstSeenAt, LastSeenAt, CollectedAt, CreatedAt, UpdatedAt                                                     pgtype.Timestamptz
	Created                                                                                                        bool
}

func (q *Queries) CreateTemuRun(ctx context.Context, id, orgID, createdBy pgtype.UUID, browserKey, keyword, region string, targetCount int32) (TemuRunRow, error) {
	var row TemuRunRow
	err := q.db.QueryRow(ctx, `INSERT INTO app.temu_collection_runs(id,org_id,browser_key,keyword,region,target_count,state,created_by)
VALUES($1,$2,$3,$4,$5,$6,'queued',$7)
RETURNING id,org_id,created_by,browser_key,keyword,region,target_count,state,total_count,new_count,skipped_count,failed_count,last_error,created_at,started_at,finished_at,updated_at`, id, orgID, browserKey, keyword, region, targetCount, createdBy).
		Scan(&row.ID, &row.OrgID, &row.CreatedBy, &row.BrowserKey, &row.Keyword, &row.Region, &row.TargetCount, &row.State, &row.TotalCount, &row.NewCount, &row.SkippedCount, &row.FailedCount, &row.LastError, &row.CreatedAt, &row.StartedAt, &row.FinishedAt, &row.UpdatedAt)
	return row, err
}

func (q *Queries) GetTemuRun(ctx context.Context, orgID, id pgtype.UUID) (TemuRunRow, error) {
	var row TemuRunRow
	err := q.db.QueryRow(ctx, `SELECT id,org_id,created_by,browser_key,keyword,region,target_count,state,total_count,new_count,skipped_count,failed_count,last_error,created_at,started_at,finished_at,updated_at
FROM app.temu_collection_runs WHERE org_id=$1 AND id=$2`, orgID, id).
		Scan(&row.ID, &row.OrgID, &row.CreatedBy, &row.BrowserKey, &row.Keyword, &row.Region, &row.TargetCount, &row.State, &row.TotalCount, &row.NewCount, &row.SkippedCount, &row.FailedCount, &row.LastError, &row.CreatedAt, &row.StartedAt, &row.FinishedAt, &row.UpdatedAt)
	return row, err
}

func (q *Queries) UpdateTemuRun(ctx context.Context, orgID, id pgtype.UUID, state string, total, fresh, skipped, failed int32, lastError *string, started, finished pgtype.Timestamptz) error {
	_, err := q.db.Exec(ctx, `UPDATE app.temu_collection_runs
SET state=$3,total_count=$4,new_count=$5,skipped_count=$6,failed_count=$7,last_error=$8,
    started_at=COALESCE($9,started_at),finished_at=$10,updated_at=clock_timestamp(),row_version=row_version+1
WHERE org_id=$1 AND id=$2`, orgID, id, state, total, fresh, skipped, failed, lastError, started, finished)
	return err
}

func (q *Queries) UpsertTemuItem(ctx context.Context, id, orgID pgtype.UUID, sourceItemID, title, sourceURL, region, keyword, boxID, status, matchMethod string, confidence *float64, payload, detail, imageURLs []byte, lastError *string) (TemuItemRow, error) {
	var row TemuItemRow
	err := q.db.QueryRow(ctx, `INSERT INTO app.temu_items(id,org_id,source_item_id,title,source_url,region,keyword,collection_box_detail_id,status,match_method,match_confidence,payload,detail,image_urls,last_error,failure_count,collected_at)
VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,CASE WHEN $9='failed' THEN 1 ELSE 0 END,CASE WHEN $9='completed' THEN clock_timestamp() ELSE NULL END)
ON CONFLICT (org_id,platform,source_item_id) DO UPDATE SET
 title=EXCLUDED.title,source_url=EXCLUDED.source_url,region=EXCLUDED.region,keyword=EXCLUDED.keyword,
 collection_box_detail_id=COALESCE(NULLIF(EXCLUDED.collection_box_detail_id,''),app.temu_items.collection_box_detail_id),status=EXCLUDED.status,
 match_method=EXCLUDED.match_method,match_confidence=EXCLUDED.match_confidence,payload=EXCLUDED.payload,
 detail=CASE WHEN EXCLUDED.status IN ('completed','fetching_detail') THEN EXCLUDED.detail ELSE app.temu_items.detail END,
 image_urls=CASE WHEN EXCLUDED.status='completed' THEN EXCLUDED.image_urls ELSE app.temu_items.image_urls END,
 last_error=EXCLUDED.last_error,failure_count=CASE WHEN EXCLUDED.status='failed' THEN app.temu_items.failure_count+1 ELSE app.temu_items.failure_count END,
 last_seen_at=clock_timestamp(),collected_at=CASE WHEN EXCLUDED.status='completed' THEN clock_timestamp() ELSE app.temu_items.collected_at END,updated_at=clock_timestamp()
	RETURNING id,org_id,platform,channel,source_item_id,title,source_url,region,keyword,collection_box_detail_id,status,match_method,match_confidence,payload,detail,image_urls,last_error,failure_count,first_seen_at,last_seen_at,collected_at,created_at,updated_at,(xmax = 0)`,
		id, orgID, sourceItemID, title, sourceURL, region, keyword, boxID, status, matchMethod, confidence, payload, detail, imageURLs, lastError).
		Scan(&row.ID, &row.OrgID, &row.Platform, &row.Channel, &row.SourceItemID, &row.Title, &row.SourceURL, &row.Region, &row.Keyword, &row.CollectionBoxDetailID, &row.Status, &row.MatchMethod, &row.MatchConfidence, &row.Payload, &row.Detail, &row.ImageURLs, &row.LastError, &row.FailureCount, &row.FirstSeenAt, &row.LastSeenAt, &row.CollectedAt, &row.CreatedAt, &row.UpdatedAt, &row.Created)
	return row, err
}

func (q *Queries) ListTemuItems(ctx context.Context, orgID pgtype.UUID, limit, offset int32) ([]TemuItemRow, error) {
	rows, err := q.db.Query(ctx, `SELECT id,org_id,platform,channel,source_item_id,title,source_url,region,keyword,collection_box_detail_id,status,match_method,match_confidence,payload,detail,image_urls,last_error,failure_count,first_seen_at,last_seen_at,collected_at,created_at,updated_at
FROM app.temu_items WHERE org_id=$1 ORDER BY last_seen_at DESC,id DESC LIMIT $2 OFFSET $3`, orgID, limit, offset)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := make([]TemuItemRow, 0)
	for rows.Next() {
		var row TemuItemRow
		if err := rows.Scan(&row.ID, &row.OrgID, &row.Platform, &row.Channel, &row.SourceItemID, &row.Title, &row.SourceURL, &row.Region, &row.Keyword, &row.CollectionBoxDetailID, &row.Status, &row.MatchMethod, &row.MatchConfidence, &row.Payload, &row.Detail, &row.ImageURLs, &row.LastError, &row.FailureCount, &row.FirstSeenAt, &row.LastSeenAt, &row.CollectedAt, &row.CreatedAt, &row.UpdatedAt); err != nil {
			return nil, err
		}
		result = append(result, row)
	}
	return result, rows.Err()
}

func (q *Queries) CountTemuItems(ctx context.Context, orgID pgtype.UUID) (int64, error) {
	var total int64
	err := q.db.QueryRow(ctx, `SELECT count(*) FROM app.temu_items WHERE org_id=$1`, orgID).Scan(&total)
	return total, err
}

func (q *Queries) GetTemuItem(ctx context.Context, orgID, id pgtype.UUID) (TemuItemRow, error) {
	var row TemuItemRow
	err := q.db.QueryRow(ctx, `SELECT id,org_id,platform,channel,source_item_id,title,source_url,region,keyword,collection_box_detail_id,status,match_method,match_confidence,payload,detail,image_urls,last_error,failure_count,first_seen_at,last_seen_at,collected_at,created_at,updated_at
FROM app.temu_items WHERE org_id=$1 AND id=$2`, orgID, id).
		Scan(&row.ID, &row.OrgID, &row.Platform, &row.Channel, &row.SourceItemID, &row.Title, &row.SourceURL, &row.Region, &row.Keyword, &row.CollectionBoxDetailID, &row.Status, &row.MatchMethod, &row.MatchConfidence, &row.Payload, &row.Detail, &row.ImageURLs, &row.LastError, &row.FailureCount, &row.FirstSeenAt, &row.LastSeenAt, &row.CollectedAt, &row.CreatedAt, &row.UpdatedAt)
	return row, err
}

func (q *Queries) GetTemuItemBySourceID(ctx context.Context, orgID pgtype.UUID, sourceItemID string) (TemuItemRow, error) {
	var row TemuItemRow
	err := q.db.QueryRow(ctx, `SELECT id,org_id,platform,channel,source_item_id,title,source_url,region,keyword,collection_box_detail_id,status,match_method,match_confidence,payload,detail,image_urls,last_error,failure_count,first_seen_at,last_seen_at,collected_at,created_at,updated_at
FROM app.temu_items WHERE org_id=$1 AND source_item_id=$2`, orgID, sourceItemID).
		Scan(&row.ID, &row.OrgID, &row.Platform, &row.Channel, &row.SourceItemID, &row.Title, &row.SourceURL, &row.Region, &row.Keyword, &row.CollectionBoxDetailID, &row.Status, &row.MatchMethod, &row.MatchConfidence, &row.Payload, &row.Detail, &row.ImageURLs, &row.LastError, &row.FailureCount, &row.FirstSeenAt, &row.LastSeenAt, &row.CollectedAt, &row.CreatedAt, &row.UpdatedAt)
	return row, err
}

func (q *Queries) UpdateTemuItemImages(ctx context.Context, orgID, id pgtype.UUID, imageURLs []byte) error {
	_, err := q.db.Exec(ctx, `UPDATE app.temu_items SET image_urls=$3,updated_at=clock_timestamp() WHERE org_id=$1 AND id=$2`, orgID, id, imageURLs)
	return err
}

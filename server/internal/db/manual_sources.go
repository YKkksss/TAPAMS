package db

import (
	"context"
	"time"

	"github.com/google/uuid"
)

// 自主上传与采集抠图、印花直传共享按内容去重的原图。单独记录加入和移除，避免改写原图的分类或引用。
const manualSources = `
 FROM app.source_items s
 JOIN app.source_images i ON i.org_id=s.org_id AND i.source_id=s.id AND i.sort_no=0
 JOIN app.assets a ON a.org_id=i.org_id AND a.id=i.asset_id AND a.state='ready'
 LEFT JOIN LATERAL (
   SELECT action,occurred_at FROM app.audit_events
   WHERE org_id=s.org_id AND entity_type='source' AND entity_id=s.id
     AND action IN ('source.manual_add','source.manual_remove')
   ORDER BY occurred_at DESC,id DESC LIMIT 1
 ) m ON true
 WHERE s.org_id=$1 AND s.channel='upload' AND s.source_key LIKE 'upload:%'`

type ManualSource struct {
	ID         uuid.UUID `json:"id"`
	Revision   int32     `json:"revision"`
	Name       string    `json:"name"`
	Asset      uuid.UUID `json:"asset_id"`
	Added      time.Time `json:"added_at"`
	Active     bool      `json:"active"`
	Extracted  bool      `json:"extracted"`
	Failed     bool      `json:"failed"`
	Stage      string    `json:"stage"`
	Batch      string    `json:"batch_id,omitempty"`
	Done       int       `json:"done"`
	Total      int       `json:"total"`
	Variations int       `json:"variations"`
}

// 每张图对应一个抠图批次。后续裂变以抠图批次为唯一键，正背面共用一个批次。
const manualFlow = `
 FROM app.batches b
 LEFT JOIN app.batches v ON v.org_id=b.org_id AND v.request_key='studio:auto:'||b.id::text
 LEFT JOIN LATERAL (
   SELECT true AS blocked FROM app.audit_events e
   WHERE e.org_id=b.org_id AND e.entity_type='batch' AND e.entity_id=b.id
     AND e.action='generation.auto_blocked' LIMIT 1
 ) stop ON true
 WHERE b.org_id=$1 AND b.kind='generate' AND b.selection->>'mode'='extract'
 AND b.selection->>'product_id' LIKE 'manual:%'`

const byManualSource = manualFlow + ` AND b.selection->>'product_id'='manual:'||`

const autoPending = `b.state='succeeded' AND b.selection ? 'manual_variations' AND v.id IS NULL AND stop.blocked IS NULL`

func (q *Queries) ManualWorkflowActive(ctx context.Context, org, source uuid.UUID) (bool, error) {
	var active bool
	err := q.db.QueryRow(ctx, `SELECT EXISTS(SELECT 1`+byManualSource+`$2::uuid::text
	 AND (b.state='running' OR v.state='running' OR (`+autoPending+`)))`, org, source).Scan(&active)
	return active, err
}

// 只领取所有面均已成功入库且没有后续批次的参考图。事务退出前一直持有父批次锁。
func (q *Queries) NextManualVariation(ctx context.Context, org uuid.UUID) (batch, member uuid.UUID, count int, versions []uuid.UUID, err error) {
	err = q.db.QueryRow(ctx, `SELECT b.id,b.created_by,(b.selection->>'manual_variations')::int,
	  ARRAY(SELECT (s.result->>'version_id')::uuid FROM app.steps s
	    WHERE s.org_id=b.org_id AND s.batch_id=b.id AND s.kind='generate' ORDER BY s.id)
	  `+manualFlow+` AND (`+autoPending+`) AND b.request_key LIKE 'studio:extract:%'
	  ORDER BY b.finished_at,b.id LIMIT 1 FOR UPDATE OF b SKIP LOCKED`, org).Scan(&batch, &member, &count, &versions)
	return
}

func (q *Queries) ListManualSources(ctx context.Context, org uuid.UUID, offset, limit int) ([]ManualSource, int, error) {
	const visible = manualSources + " AND m.action='source.manual_add'"
	var total int
	if err := q.db.QueryRow(ctx, "SELECT count(*)"+visible, org).Scan(&total); err != nil {
		return nil, 0, err
	}
	rows, err := q.db.Query(ctx, `WITH page AS (
	 SELECT s.id,s.revision,s.metadata->>'name' AS name,a.id AS asset,m.occurred_at AS added`+visible+`
	 ORDER BY m.occurred_at DESC,s.id DESC LIMIT $2 OFFSET $3
	)
	SELECT p.*,coalesce(j.state='running' OR j.pending,false),coalesce(j.extracted,false),
	  coalesce(j.state IN ('failed','partial_failed') OR j.blocked,false),
	  CASE WHEN j.batch IS NULL THEN 'uploaded'
	       WHEN j.blocked THEN 'blocked'
	       WHEN t.uncertain THEN 'uncertain'
	       WHEN j.state='cancelled' THEN 'cancelled'
	       WHEN j.pending THEN 'pending' WHEN j.varying THEN 'variation'
	       WHEN t.analysis THEN 'analysis' ELSE 'extract' END,
	  coalesce(j.batch::text,''),t.done,t.total,coalesce(j.variations,0)
	FROM page p LEFT JOIN LATERAL (
	  SELECT coalesce(v.id,b.id) AS batch,coalesce(v.state,b.state) AS state,
	    b.state='succeeded' AS extracted,v.id IS NOT NULL AS varying,stop.blocked,
	    (b.selection->>'manual_variations')::int AS variations,(`+autoPending+`) AS pending
	    `+byManualSource+`p.id::text ORDER BY b.created_at DESC,b.id DESC LIMIT 1
	) j ON true
	CROSS JOIN LATERAL (
	  SELECT bool_or(state='uncertain') AS uncertain,
	    bool_or(kind='extract' AND state<>'succeeded') AS analysis,
	    count(*) FILTER(WHERE kind='generate' AND state='succeeded') AS done,
	    count(*) FILTER(WHERE kind='generate') AS total
	  FROM app.steps WHERE org_id=$1 AND batch_id=j.batch
	) t ORDER BY p.added DESC,p.id DESC`, org, limit, offset)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	items := []ManualSource{}
	for rows.Next() {
		var v ManualSource
		if err := rows.Scan(&v.ID, &v.Revision, &v.Name, &v.Asset, &v.Added, &v.Active, &v.Extracted, &v.Failed, &v.Stage, &v.Batch, &v.Done, &v.Total, &v.Variations); err != nil {
			return nil, 0, err
		}
		items = append(items, v)
	}
	return items, total, rows.Err()
}

// 调用方已按固定顺序锁定来源，避免重复点选并发创建任务。
func (q *Queries) ManualSourceInfo(ctx context.Context, org, source uuid.UUID) (asset, image uuid.UUID, name string, visible bool, err error) {
	err = q.db.QueryRow(ctx, `SELECT a.id,i.id,s.metadata->>'name',coalesce(m.action='source.manual_add',false)`+manualSources+" AND s.id=$2", org, source).Scan(&asset, &image, &name, &visible)
	return
}

// 按生成批次判定印花来源，同一原图也可以由其他渠道提取。
func (q *Queries) ManualDesignSources(ctx context.Context, org uuid.UUID, sources []uuid.UUID) (map[uuid.UUID]bool, error) {
	rows, err := q.db.Query(ctx, `SELECT s.id FROM app.source_items s
	JOIN app.batches b ON b.org_id=s.org_id AND b.id=s.batch_id
	WHERE s.org_id=$1 AND s.id=ANY($2::uuid[]) AND b.kind='generate'
	AND b.selection->>'mode'='extract' AND b.selection->>'product_id' LIKE 'manual:%'`, org, sources)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	found := map[uuid.UUID]bool{}
	for rows.Next() {
		var id uuid.UUID
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		found[id] = true
	}
	return found, rows.Err()
}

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
	ID        uuid.UUID `json:"id"`
	Revision  int32     `json:"revision"`
	Name      string    `json:"name"`
	Asset     uuid.UUID `json:"asset_id"`
	Added     time.Time `json:"added_at"`
	Active    bool      `json:"active"`
	Extracted bool      `json:"extracted"`
	Failed    bool      `json:"failed"`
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
	SELECT p.*, coalesce(j.active,false),coalesce(j.done,false),coalesce(j.failed,false)
	FROM page p LEFT JOIN (
	  SELECT b.selection->>'product_id' AS product,
	   bool_or(t.state IN ('blocked','queued','running','waiting_external','waiting_device','uncertain')) AS active,
	   bool_or(t.kind='generate' AND t.state='succeeded') AS done,
	   bool_or(t.state IN ('failed','cancelled')) AS failed
	  FROM app.batches b JOIN app.steps t ON t.org_id=b.org_id AND t.batch_id=b.id
	  WHERE b.org_id=$1 AND b.kind='generate' AND b.selection->>'mode'='extract'
	    AND t.kind IN ('extract','generate')
	    AND b.selection->>'product_id' IN (SELECT 'manual:'||id::text FROM page)
	  GROUP BY 1
	) j ON j.product='manual:'||p.id::text ORDER BY p.added DESC,p.id DESC`, org, limit, offset)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	items := []ManualSource{}
	for rows.Next() {
		var v ManualSource
		if err := rows.Scan(&v.ID, &v.Revision, &v.Name, &v.Asset, &v.Added, &v.Active, &v.Extracted, &v.Failed); err != nil {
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

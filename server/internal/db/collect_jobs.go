package db

import (
	"context"
	"encoding/json"
	"errors"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// 每个店铺沿用原入箱幂等键。第一条记录负责领取，整个组在同一事务内切换阶段。
type CollectReservation struct {
	DraftTarget
	Actor    uuid.UUID `json:"actor"`
	Publish  bool      `json:"publish,omitempty"`
	Job      uuid.UUID `json:"job_id"`
	Position int       `json:"position"`
	Size     int       `json:"group_size"`
}
type CollectWork struct {
	Org, Member, Job uuid.UUID
	Targets          []DraftTarget
	Publish          bool
	Saved            json.RawMessage
}

func (q *Queries) CollectActorActive(ctx context.Context, org, member uuid.UUID) error {
	var ok bool
	err := q.db.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM app.members m JOIN app.users u ON u.id=m.user_id JOIN app.organizations o ON o.id=m.org_id WHERE m.org_id=$1 AND m.id=$2 AND m.role IN ('operator','admin') AND m.state='active' AND u.state='active' AND o.state='active')`, org, member).Scan(&ok)
	if err == nil && !ok {
		return pgx.ErrNoRows
	}
	return err
}

// 上架受理后只轮询发布记录。一次领取一店，领取后释放行锁，再进行网络查询。
type PublishCheck struct {
	ID, Shop, Member           uuid.UUID
	Detail, External, Previous string
	Attempts                   int
}

func (q *Queries) ClaimPublishCheck(ctx context.Context, org uuid.UUID) (PublishCheck, error) {
	var p PublishCheck
	err := q.db.QueryRow(ctx, `WITH candidate AS (
 SELECT id FROM app.collect_box_items
 WHERE org_id=$1 AND state='created' AND detail_id IS NOT NULL AND request_snapshot ? 'job_id'
 AND response_snapshot->>'verified'='true' AND response_snapshot->>'publish_status' IN ('accepted','submitting','unknown')
 AND NOT (response_snapshot ? 'poll_finished')
 AND updated_at<=now()-CASE WHEN response_snapshot->>'publish_status'='submitting' THEN interval '2 minutes'
 WHEN response_snapshot ? 'poll_count' THEN interval '45 seconds' ELSE interval '12 seconds' END
 ORDER BY updated_at,id LIMIT 1 FOR UPDATE SKIP LOCKED)
 UPDATE app.collect_box_items b SET response_snapshot=response_snapshot||jsonb_build_object('poll_count',coalesce((response_snapshot->>'poll_count')::int,0)+1),
 updated_at=clock_timestamp(),row_version=row_version+1 FROM candidate c WHERE b.org_id=$1 AND b.id=c.id
 RETURNING b.id,shop_id,(request_snapshot->>'actor')::uuid,detail_id,response_snapshot->>'publish_shop_id',response_snapshot->>'publish_status',(response_snapshot->>'poll_count')::int`, org).Scan(&p.ID, &p.Shop, &p.Member, &p.Detail, &p.External, &p.Previous, &p.Attempts)
	return p, err
}

func (q *Queries) ClaimCollect(ctx context.Context, org uuid.UUID) (CollectWork, error) {
	var w CollectWork
	w.Org = org
	var job string
	err := q.db.QueryRow(ctx, `SELECT request_snapshot->>'job_id',(request_snapshot->>'actor')::uuid FROM app.collect_box_items
 WHERE org_id=$1 AND state='submitting' AND request_snapshot->>'position'='0' AND request_snapshot ? 'job_id'
 AND NOT coalesce(response_snapshot ? 'phase',false)
 ORDER BY updated_at,id LIMIT 1 FOR UPDATE SKIP LOCKED`, org).Scan(&job, &w.Member)
	if err != nil {
		return w, err
	}
	w.Job, err = uuid.Parse(job)
	if err != nil {
		return w, err
	}
	rows, err := q.db.Query(ctx, `SELECT id,request_snapshot,response_snapshot->'reuse' FROM app.collect_box_items
 WHERE org_id=$1 AND state='submitting' AND request_snapshot->>'job_id'=$2 AND (request_snapshot->>'actor')::uuid=$3
 ORDER BY (request_snapshot->>'position')::int FOR UPDATE`, org, job, w.Member)
	if err != nil {
		return w, err
	}
	defer rows.Close()
	size := 0
	for rows.Next() {
		var id uuid.UUID
		var raw, cache json.RawMessage
		if err := rows.Scan(&id, &raw, &cache); err != nil {
			return w, err
		}
		var r CollectReservation
		if err := json.Unmarshal(raw, &r); err != nil {
			return w, err
		}
		if len(w.Targets) == 0 {
			size, w.Publish = r.Size, r.Publish
		}
		if r.Job != w.Job || r.Position != len(w.Targets) || size != r.Size || r.Publish != w.Publish {
			return w, errors.New("入箱任务分组不一致")
		}
		if len(cache) > 4 && len(w.Saved) == 0 {
			w.Saved = cache
		}
		r.Reservation = id
		w.Targets = append(w.Targets, r.DraftTarget)
	}
	if err := rows.Err(); err != nil {
		return w, err
	}
	if size < 1 || len(w.Targets) != size {
		return w, errors.New("入箱任务缺少目标")
	}
	return w, q.CollectProgress(ctx, w, json.RawMessage(`{"phase":"checking"}`))
}

func (q *Queries) CollectProgress(ctx context.Context, w CollectWork, patch json.RawMessage) error {
	tag, err := q.db.Exec(ctx, `UPDATE app.collect_box_items SET response_snapshot=coalesce(response_snapshot,'{}'::jsonb)||$3::jsonb,
 updated_at=clock_timestamp(), row_version=row_version+1
 WHERE org_id=$1 AND request_snapshot->>'job_id'=$2 AND state='submitting'`, w.Org, w.Job.String(), patch)
	if err == nil && tag.RowsAffected() != int64(len(w.Targets)) {
		return pgx.ErrNoRows
	}
	return err
}

// 只处理已领取且超过执行时限的任务。可能已对外写入的任务绝不重新入队。
func (q *Queries) RecoverCollect(ctx context.Context, org uuid.UUID) error {
	_, err := q.db.Exec(ctx, `UPDATE app.collect_box_items SET
 state=CASE WHEN response_snapshot->>'phase' IN ('creating','verifying') THEN 'uncertain' ELSE 'failed' END,
 detail_id=nullif(response_snapshot->>'detail_id',''),
 last_error=CASE WHEN response_snapshot->>'phase' IN ('creating','verifying') THEN '执行中断，商品可能已创建，请核实妙手采集箱，勿重复提交' ELSE '后台执行中断，未创建商品，请重新核对后提交' END,
 updated_at=clock_timestamp(),row_version=row_version+1
 WHERE org_id=$1 AND state='submitting' AND request_snapshot ? 'job_id' AND response_snapshot ? 'phase'
 AND updated_at < now()-interval '15 minutes'`, org)
	return err
}

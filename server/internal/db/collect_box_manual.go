package db

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

type CollectBoxItem struct {
	ShopName, PrintCode string
	Actor               uuid.UUID
	ID                  uuid.UUID
	DraftID             uuid.UUID
	ShopID              uuid.UUID
	State               string
	DetailID            string
	RequestSnapshot     json.RawMessage
	ResponseSnapshot    json.RawMessage
	LastError           string
	CreatedAt           time.Time
	UpdatedAt           time.Time
	RowVersion          int64
}

// BeginCollectBoxItem 以请求键幂等地创建或恢复一条采集箱创建记录。
// 已成功记录直接返回，避免网络超时后盲目重复创建。
func (q *Queries) BeginCollectBoxItem(ctx context.Context, org, member, draft, shop uuid.UUID, requestKey string, requestHash []byte, snapshot json.RawMessage) (CollectBoxItem, bool, error) {
	var item CollectBoxItem
	err := q.db.QueryRow(ctx, `
		SELECT id,draft_id,shop_id,state,COALESCE(detail_id,''),request_snapshot,COALESCE(response_snapshot,'null'::jsonb),COALESCE(last_error,''),created_at,updated_at,row_version
		FROM app.collect_box_items WHERE org_id=$1 AND request_key=$2`, org, requestKey).Scan(
		&item.ID, &item.DraftID, &item.ShopID, &item.State, &item.DetailID, &item.RequestSnapshot, &item.ResponseSnapshot, &item.LastError, &item.CreatedAt, &item.UpdatedAt, &item.RowVersion,
	)
	if err == nil {
		// created、uncertain 和仍在提交中的记录都不能自动再次调用上游，
		// 避免网络超时后妙手已成功而本系统重复创建商品。
		if item.State == "created" || item.State == "uncertain" || item.State == "submitting" {
			return item, true, nil
		}
		updated, updateErr := q.db.Exec(ctx, `
			UPDATE app.collect_box_items SET state='submitting',request_hash=$3,request_snapshot=$4,response_snapshot=jsonb_build_object('reuse',response_snapshot->'reuse'),last_error=NULL,updated_at=clock_timestamp(),row_version=row_version+1
			WHERE org_id=$1 AND id=$2 AND state='failed' AND detail_id IS NULL AND row_version=$5`, org, item.ID, requestHash, snapshot, item.RowVersion)
		if updateErr != nil || updated.RowsAffected() != 1 {
			return CollectBoxItem{}, false, errors.Join(updateErr, pgx.ErrNoRows)
		}
		item.State = "submitting"
		item.RequestSnapshot = snapshot
		item.ResponseSnapshot = nil
		item.LastError = ""
		item.RowVersion++
		return item, false, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return CollectBoxItem{}, false, err
	}
	item = CollectBoxItem{ID: uuid.New(), DraftID: draft, ShopID: shop, State: "submitting", RequestSnapshot: snapshot}
	_, err = q.db.Exec(ctx, `
		INSERT INTO app.collect_box_items(id,org_id,draft_id,shop_id,request_key,request_hash,state,request_snapshot,created_by)
		VALUES($1,$2,$3,$4,$5,$6,'submitting',$7,$8)`, item.ID, org, draft, shop, requestKey, requestHash, snapshot, member)
	if err != nil {
		return CollectBoxItem{}, false, err
	}
	return item, false, nil
}

func (q *Queries) FinishCollectBoxItem(ctx context.Context, org, id uuid.UUID, detailID string, response json.RawMessage) error {
	tag, err := q.db.Exec(ctx, `
		UPDATE app.collect_box_items SET state='created',detail_id=$3,response_snapshot=$4,last_error=NULL,updated_at=clock_timestamp(),row_version=row_version+1
		WHERE org_id=$1 AND id=$2 AND state='submitting'`, org, id, detailID, response)
	if err == nil && tag.RowsAffected() != 1 {
		return pgx.ErrNoRows
	}
	return err
}

// 只合并本次上架回执，不覆盖已经核实的终态或原有图片和入箱记录。
func (q *Queries) UpdateCollectPublish(ctx context.Context, org, id uuid.UUID, detailID, previous string, patch json.RawMessage) error {
	tag, err := q.db.Exec(ctx, `
		UPDATE app.collect_box_items SET response_snapshot=response_snapshot || $5::jsonb,updated_at=clock_timestamp(),row_version=row_version+1
		WHERE org_id=$1 AND id=$2 AND state='created' AND detail_id=$3
		AND response_snapshot->>'verified'='true' AND response_snapshot->>'publish_status'=$4
		AND $4 IN ('submitting','accepted','unknown')`, org, id, detailID, previous, patch)
	if err == nil && tag.RowsAffected() != 1 {
		return pgx.ErrNoRows
	}
	return err
}

func (q *Queries) FailCollectBoxItem(ctx context.Context, org, id uuid.UUID, state, message string, response json.RawMessage) error {
	if state != "failed" && state != "uncertain" {
		state = "failed"
	}
	tag, err := q.db.Exec(ctx, `
		UPDATE app.collect_box_items SET state=$3,response_snapshot=$4,last_error=$5,updated_at=clock_timestamp(),row_version=row_version+1
		WHERE org_id=$1 AND id=$2 AND state='submitting'`, org, id, state, response, message)
	if err == nil && tag.RowsAffected() != 1 {
		return pgx.ErrNoRows
	}
	return err
}

func (q *Queries) ListCollectBoxItems(ctx context.Context, org uuid.UUID, draftID *uuid.UUID) ([]CollectBoxItem, error) {
	rows, err := q.db.Query(ctx, `
		SELECT id,draft_id,shop_id,state,COALESCE(detail_id,''),request_snapshot,COALESCE(response_snapshot,'null'::jsonb),COALESCE(last_error,''),created_at,updated_at,row_version,
        coalesce((SELECT name FROM app.shops WHERE org_id=$1 AND id=b.shop_id),''),
        coalesce((SELECT pc.code::text FROM app.products p JOIN app.print_codes pc ON pc.id=p.print_code_id AND pc.org_id=p.org_id WHERE p.org_id=$1 AND p.id=b.draft_id),''),
        coalesce((request_snapshot->>'actor')::uuid,created_by,'00000000-0000-0000-0000-000000000000'::uuid)
		FROM app.collect_box_items b
		WHERE org_id=$1 AND ($2::uuid IS NULL OR draft_id=$2)
		ORDER BY updated_at DESC,id`, org, draftID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := make([]CollectBoxItem, 0)
	for rows.Next() {
		var item CollectBoxItem
		if err := rows.Scan(&item.ID, &item.DraftID, &item.ShopID, &item.State, &item.DetailID, &item.RequestSnapshot, &item.ResponseSnapshot, &item.LastError, &item.CreatedAt, &item.UpdatedAt, &item.RowVersion, &item.ShopName, &item.PrintCode, &item.Actor); err != nil {
			return nil, err
		}
		result = append(result, item)
	}
	return result, rows.Err()
}

// 只能在调用方的授权事务中整组执行。保留原始回执、图片和版本，重新预检不会自动投递。
func (q *Queries) ConfirmCollectAbsent(ctx context.Context, org uuid.UUID, item CollectBoxItem) error {
	tag, err := q.db.Exec(ctx, `UPDATE app.collect_box_items
 SET state='failed',last_error='已核实未创建，可返回发布稿重新预检',
 response_snapshot=response_snapshot||'{"confirmed_absent":true}'::jsonb,
 updated_at=clock_timestamp(),row_version=row_version+1
 WHERE org_id=$1 AND draft_id=$2 AND id=$3 AND row_version=$4 AND state='uncertain' AND detail_id IS NULL
 AND coalesce(response_snapshot->>'detail_id','')='' AND NOT (response_snapshot @> '{"detail_hint":true}')`,
		org, item.DraftID, item.ID, item.RowVersion)
	if err == nil && tag.RowsAffected() != 1 {
		return ErrShopConflict
	}
	return err
}

package db

import (
	"encoding/json"
	"errors"
	"os"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// 只允许在一次性空白测试实例中运行。缺少隔离实例时跳过，不连接业务库。
func TestCollectQueuePostgres(t *testing.T) {
	if os.Getenv("TAPAMS_ISOLATED_COLLECT_TEST") != "1" {
		t.Skip("需要隔离 PostgreSQL")
	}
	ctx := t.Context()
	conn, err := pgx.Connect(ctx, "host=/var/run/postgresql dbname=collect_queue_test user=postgres")
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close(ctx)
	tx, err := conn.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	_, err = tx.Exec(ctx, `CREATE SCHEMA app;
 CREATE TABLE app.collect_box_items(id uuid PRIMARY KEY,org_id uuid,draft_id uuid,shop_id uuid,request_key text,request_hash bytea,state text,detail_id text,request_snapshot jsonb,response_snapshot jsonb,last_error text,created_by uuid,created_at timestamptz default now(),updated_at timestamptz default now(),row_version bigint default 1, unique(org_id,request_key));
 CREATE TABLE app.shops(id uuid,org_id uuid,name text);
 CREATE TABLE app.print_codes(id uuid,org_id uuid,code text);
 CREATE TABLE app.products(id uuid,org_id uuid,print_code_id uuid);`)
	if err != nil {
		t.Fatal(err)
	}
	q := New(tx)
	org, actor, job, draft := uuid.New(), uuid.New(), uuid.New(), uuid.New()
	if err := q.BindOrganization(ctx, org.String()); err != nil {
		t.Fatal(err)
	}
	var ids []uuid.UUID
	for i := 0; i < 3; i++ {
		r := CollectReservation{DraftTarget: DraftTarget{Draft: draft, Shop: uuid.New(), Revision: 2}, Job: job, Actor: actor, Position: i, Size: 3, Publish: true}
		raw, _ := json.Marshal(r)
		item, used, err := q.BeginCollectBoxItem(ctx, org, actor, draft, r.Shop, r.Shop.String(), []byte{1}, raw)
		if err != nil || used {
			t.Fatal("排队失败", err)
		}
		ids = append(ids, item.ID)
		if _, used, err = q.BeginCollectBoxItem(ctx, org, actor, draft, r.Shop, r.Shop.String(), []byte{1}, raw); err != nil || !used {
			t.Fatal("重复提交没有拦截", err)
		}
	}
	if _, err = q.ClaimCollect(ctx, uuid.New()); !errors.Is(err, pgx.ErrNoRows) {
		t.Fatal("跨组织领取", err)
	}
	w, err := q.ClaimCollect(ctx, org)
	if err != nil || w.Job != job || len(w.Targets) != 3 || !w.Publish || w.Member != actor {
		t.Fatal("整组领取失败", err)
	}
	if _, err = q.ClaimCollect(ctx, org); !errors.Is(err, pgx.ErrNoRows) {
		t.Fatal("重复领取", err)
	}
	if err = q.CollectProgress(ctx, w, json.RawMessage(`{"phase":"uploading","image_done":7}`)); err != nil {
		t.Fatal(err)
	}
	list, err := q.ListCollectBoxItems(ctx, org, &draft)
	if err != nil || len(list) != 3 {
		t.Fatal("读取进度", err)
	}
	for i, id := range ids {
		if w.Targets[i].Reservation != id {
			t.Fatal("顺序错误")
		}
		if err = q.FinishCollectBoxItem(ctx, org, id, "101", json.RawMessage(`{"verified":true,"publish_status":"accepted","publish_shop_id":"13"}`)); err != nil {
			t.Fatal(err)
		}
	}
	if _, err = tx.Exec(ctx, "UPDATE app.collect_box_items SET updated_at=now()-interval '2 minutes'"); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 3; i++ {
		p, e := q.ClaimPublishCheck(ctx, org)
		if e != nil || p.Detail != "101" || p.Attempts != 1 || p.Member != actor {
			t.Fatal("查询上架", e)
		}
		if err = q.UpdateCollectPublish(ctx, org, p.ID, p.Detail, p.Previous, json.RawMessage(`{"publish_status":"published","published":true}`)); err != nil {
			t.Fatal(err)
		}
	}
	if _, err = q.ClaimPublishCheck(ctx, org); !errors.Is(err, pgx.ErrNoRows) {
		t.Fatal("终态仍在轮询", err)
	}
	if err = q.RecoverCollect(ctx, org); err != nil {
		t.Fatal(err)
	}
	if err = q.ConfirmCollectAbsent(ctx, org, list[0]); !errors.Is(err, ErrShopConflict) {
		t.Fatal("已入箱不得恢复", err)
	}
	shop := uuid.New()
	raw, _ := json.Marshal(CollectReservation{Job: uuid.New(), Actor: actor, Size: 1, DraftTarget: DraftTarget{Draft: draft, Shop: shop}})
	row, _, err := q.BeginCollectBoxItem(ctx, org, actor, draft, shop, "recover", []byte{2}, raw)
	if err != nil {
		t.Fatal(err)
	}
	if err = q.FailCollectBoxItem(ctx, org, row.ID, "uncertain", "超时", json.RawMessage(`{"phase":"creating","reuse":{"Reused":3}}`)); err != nil {
		t.Fatal(err)
	}
	row.RowVersion = 2
	if err = q.ConfirmCollectAbsent(ctx, org, row); err != nil {
		t.Fatal(err)
	}
	if err = q.ConfirmCollectAbsent(ctx, org, row); !errors.Is(err, ErrShopConflict) {
		t.Fatal("过期回执不得再次确认", err)
	}
	if _, err = q.ClaimCollect(ctx, org); !errors.Is(err, pgx.ErrNoRows) {
		t.Fatal("确认未创建不能触发自动重试", err)
	}
	if _, used, e := q.BeginCollectBoxItem(ctx, org, actor, draft, shop, "recover", []byte{2}, raw); e != nil || used {
		t.Fatal("应允许显式重新提交", e)
	}
	retry, e := q.ClaimCollect(ctx, org)
	if e != nil || len(retry.Saved) == 0 {
		t.Fatal("没有保留可复用回执", e)
	}
}

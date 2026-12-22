package db

import (
	"context"
	"errors"
	"os"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

func TestCreativeProbe(t *testing.T) {
	url := os.Getenv("TAPAMS_CREATIVE_TEST_DB")
	if url == "" {
		t.Skip("需指定隔离数据库")
	}
	ctx := context.Background()
	conn, err := pgx.Connect(ctx, url)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close(ctx)
	tx, err := conn.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	org, batch := uuid.New(), uuid.New()
	for _, sql := range []string{
		"INSERT INTO app.organizations(id,code,name,timezone,state) VALUES($1,$1::uuid::text,'测试','Asia/Shanghai','active')",
		"INSERT INTO app.users(id,auth_subject,display_name,state) VALUES($1,$1::uuid::text,'测试','active')",
		"INSERT INTO app.members(id,org_id,user_id,role,state) VALUES($1,$1,$1,'admin','active')",
	} {
		if _, err = tx.Exec(ctx, sql, org); err != nil {
			t.Fatal(err)
		}
	}
	if _, err = tx.Exec(ctx, "SET LOCAL ROLE tapams_api"); err != nil {
		t.Fatal(err)
	}
	q := New(tx)
	if err = q.BindOrganization(ctx, org.String()); err != nil {
		t.Fatal(err)
	}
	_, err = q.CreateCreative(ctx, org, org, batch, "studio:test", make([]byte, 32), []byte(`{"model":"gpt-image-2"}`), []CreativeInput{{Mode: "front", Slot: 1}})
	if err != nil {
		t.Fatal(err)
	}
	w, err := q.TakeCreative(ctx, org, true)
	if err != nil || w.Probe != nil {
		t.Fatal("首次领取", err)
	}
	w.Probe = &CreativeProbe{Cipher: []byte("test"), RequestID: "req-test"}
	if err = q.CheckpointCreative(ctx, w, *w.Probe); err != nil {
		t.Fatal(err)
	}
	w.Probe.Scheduled = true
	if err = q.FinishCreative(ctx, w, nil, "uncertain", "等待"); err != nil {
		t.Fatal(err)
	}
	if _, err = q.TakeCreative(ctx, org, true); !errors.Is(err, pgx.ErrNoRows) {
		t.Fatal("未到时间不能回查", err)
	}
	if _, err = tx.Exec(ctx, "UPDATE app.steps SET run_after=now() WHERE id=$1", w.Step); err != nil {
		t.Fatal(err)
	}
	w, err = q.TakeCreative(ctx, org, true)
	if err != nil || w.Probe == nil || w.Probe.Scheduled {
		t.Fatal("自动回查", err)
	}
	if err = q.FinishCreative(ctx, w, nil, "uncertain", "待核对"); err != nil {
		t.Fatal(err)
	}
	jobs, err := q.CreativeHistory(ctx, org, batch, time.Now().Add(time.Minute))
	if err != nil || len(jobs) != 1 || len(jobs[0].Steps) != 1 {
		t.Fatal(err)
	}
	s := jobs[0].Steps[0]
	if s.Result != nil || !s.CanRecheck || s.Checking || s.RequestID != "req-test" {
		t.Fatal("回执不得显示为结果")
	}
	if err = q.CreativeControl(ctx, org, batch, true); !errors.Is(err, pgx.ErrNoRows) {
		t.Fatal("不允许重发", err)
	}
	if err = q.RecheckCreative(ctx, org, batch); err != nil {
		t.Fatal(err)
	}
	if err = q.RecheckCreative(ctx, org, batch); !errors.Is(err, pgx.ErrNoRows) {
		t.Fatal("禁止重复回查", err)
	}
	w, err = q.TakeCreative(ctx, org, true)
	if err != nil || w.Probe == nil || string(w.Probe.Cipher) != "test" {
		t.Fatal("手动回查", err)
	}
	if err = q.FinishCreative(ctx, w, &CreativeResult{Width: 1024}, "succeeded", ""); err != nil {
		t.Fatal(err)
	}
	if err = q.RecheckCreative(ctx, org, batch); !errors.Is(err, pgx.ErrNoRows) {
		t.Fatal("完成后不可重查", err)
	}
}

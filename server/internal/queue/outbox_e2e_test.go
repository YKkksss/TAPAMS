package queue

import (
	"context"
	"encoding/json"
	"errors"
	"github.com/jackc/pgx/v5/pgtype"
	"os"
	"tapams/server/internal/db"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/hibiken/asynq"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/redis/go-redis/v9"
)

// 该测试需要独立 PostgreSQL 和 Redis，显式设置 QUEUE_E2E=1 才运行。
func TestOutboxAsynqEndToEnd(t *testing.T) {
	if os.Getenv("QUEUE_E2E") != "1" {
		t.Skip("未启用 Outbox/Asynq 隔离端到端测试")
	}
	workerURL, seedURL, redisURL := os.Getenv("QUEUE_E2E_DATABASE_URL"), os.Getenv("QUEUE_E2E_SEED_DATABASE_URL"), os.Getenv("REDIS_URL")
	if workerURL == "" || seedURL == "" || redisURL == "" {
		t.Fatal("QUEUE_E2E_DATABASE_URL、QUEUE_E2E_SEED_DATABASE_URL 和 REDIS_URL 必须同时设置")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	workerPool, err := pgxpool.New(ctx, workerURL)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(workerPool.Close)
	seedPool, err := pgxpool.New(ctx, seedURL)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(seedPool.Close)
	redisOptions, err := redis.ParseURL(redisURL)
	if err != nil {
		t.Fatal(err)
	}
	redisClient := redis.NewClient(redisOptions)
	t.Cleanup(func() { _ = redisClient.Close() })
	if err := redisClient.Ping(ctx).Err(); err != nil {
		t.Fatal(err)
	}

	orgID, memberID, userID, batchID, stepID := uuid.New(), uuid.New(), uuid.New(), uuid.New(), uuid.New()
	eventID := seedOutboxEvent(t, ctx, seedPool, orgID, memberID, userID, batchID, stepID)
	retryEventID := uuid.New()
	t.Cleanup(func() { cleanupOutboxEvent(t, context.Background(), seedPool, orgID, userID, eventID, retryEventID) })

	publisher := NewPublisher(workerPool, redisClient, PublisherConfig{BatchSize: 10, LockFor: 30 * time.Second})
	count, err := publisher.PublishOnce(ctx)
	if err != nil || count != 1 {
		t.Fatalf("Outbox 首次投递失败: count=%d err=%v", count, err)
	}

	inspector := asynq.NewInspectorFromRedisClient(redisClient)
	taskID := "outbox:" + eventID.String()
	info, err := inspector.GetTaskInfo(QueueName, taskID)
	if err != nil {
		t.Fatal(err)
	}
	if info.ID != taskID || info.Type != TaskTypeOutbox || info.State != asynq.TaskStatePending {
		t.Fatalf("Asynq 任务信息不正确: %+v", info)
	}
	var envelope Envelope
	if err := json.Unmarshal(info.Payload, &envelope); err != nil {
		t.Fatal(err)
	}
	if envelope.EventID != eventID.String() || envelope.OrgID != orgID.String() || envelope.StepID != stepID.String() || envelope.Kind != "extract" {
		t.Fatalf("任务信封不正确: %+v", envelope)
	}

	count, err = publisher.PublishOnce(ctx)
	if err != nil || count != 0 {
		t.Fatalf("重复扫描不应重复入队: count=%d err=%v", count, err)
	}
	// 模拟队列收到任务但发布器未能回写，重复投递仍沿用原任务编号。
	change := func(sql string) {
		tx, err := seedPool.Begin(ctx)
		if err != nil {
			t.Fatal(err)
		}
		defer tx.Rollback(ctx)
		if _, err = tx.Exec(ctx, `SELECT set_config('app.org_id',$1,true)`, orgID.String()); err != nil {
			t.Fatal(err)
		}
		if tag, err := tx.Exec(ctx, sql, eventID); err != nil || tag.RowsAffected() != 1 {
			t.Fatalf("模拟丢失确认失败: %v", err)
		}
		if err = tx.Commit(ctx); err != nil {
			t.Fatal(err)
		}
	}
	change(`UPDATE app.outbox_events SET sent_at=NULL WHERE id=$1 AND sent_at IS NOT NULL`)
	if n, err := publisher.PublishOnce(ctx); err != nil || n != 1 {
		t.Fatalf("确认重投失败: %d %v", n, err)
	}
	if err = inspector.DeleteTask(QueueName, taskID); err != nil {
		t.Fatal(err)
	}
	change(`UPDATE app.outbox_events SET sent_at=now()-interval '6 minutes' WHERE id=$1`)
	if err = Recover(ctx, workerPool); err != nil {
		t.Fatal(err)
	}
	if n, err := publisher.PublishOnce(ctx); err != nil || n != 1 {
		t.Fatalf("丢失消息恢复失败: %d %v", n, err)
	}
	info, err = inspector.GetTaskInfo(QueueName, taskID)
	if err != nil {
		t.Fatal(err)
	}
	msg := asynq.NewTask(info.Type, info.Payload)
	runs := 0
	consumer := Consumer{Pool: workerPool, Handlers: map[string]Handler{"extract": func(context.Context, *db.Queries, db.DispatchStepRow, pgtype.UUID) error {
		runs++
		if runs == 1 {
			return errors.New("模拟事务中断")
		}
		return nil
	}}}
	if consumer.Process(ctx, msg) == nil {
		t.Fatal("中断应回滚")
	}
	for range 2 {
		if err = consumer.Process(ctx, msg); err != nil {
			t.Fatal(err)
		}
	}
	if runs != 2 {
		t.Fatal("重复消费产生副作用")
	}
	if err = inspector.DeleteTask(QueueName, taskID); err != nil {
		t.Fatal(err)
	}

	// Redis 不可用时，已领取事件必须释放锁并安排退避，不能永久卡在 locked 状态。
	seedOutboxOnly(t, ctx, seedPool, orgID, stepID, retryEventID)
	badRedis := redis.NewClient(&redis.Options{Addr: "127.0.0.1:1", DialTimeout: 100 * time.Millisecond, ReadTimeout: 100 * time.Millisecond, WriteTimeout: 100 * time.Millisecond})
	defer badRedis.Close()
	badPublisher := NewPublisher(workerPool, badRedis, PublisherConfig{BatchSize: 10, LockFor: 30 * time.Second})
	failedCount, err := badPublisher.PublishOnce(ctx)
	if err == nil || failedCount != 0 {
		t.Fatalf("Redis 故障未触发 Outbox 释放: count=%d err=%v", failedCount, err)
	}
	var released bool
	tx, err := seedPool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	if _, err = tx.Exec(ctx, `SELECT set_config('app.org_id',$1,true)`, orgID.String()); err != nil {
		t.Fatal(err)
	}
	if err := tx.QueryRow(ctx, `SELECT claim_key IS NULL AND locked_until IS NULL FROM app.outbox_events WHERE id=$1`, retryEventID).Scan(&released); err != nil {
		t.Fatal(err)
	}
	if !released {
		t.Fatal("Redis 故障后 Outbox 事件仍被锁定")
	}
}

func seedOutboxOnly(t *testing.T, ctx context.Context, pool *pgxpool.Pool, orgID, stepID, eventID uuid.UUID) {
	t.Helper()
	tx, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	if _, err = tx.Exec(ctx, `SELECT set_config('app.org_id', $1, true)`, orgID.String()); err != nil {
		t.Fatal(err)
	}
	if _, err = tx.Exec(ctx, `INSERT INTO app.outbox_events (id, org_id, step_id, event_key, kind, payload) VALUES ($1,$2,$3,$4,'extract','{"source":"queue-retry"}')`, eventID, orgID, stepID, "queue-"+eventID.String()); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}
}

func seedOutboxEvent(t *testing.T, ctx context.Context, pool *pgxpool.Pool, orgID, memberID, userID, batchID, stepID uuid.UUID) uuid.UUID {
	var eventID uuid.UUID
	t.Helper()
	tx, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	if _, err = tx.Exec(ctx, `SELECT set_config('app.org_id', $1, true)`, orgID.String()); err != nil {
		t.Fatal(err)
	}
	if _, err = tx.Exec(ctx, `INSERT INTO app.organizations (id, code, name, timezone, state) VALUES ($1,$2,$3,'Asia/Shanghai','active')`, orgID, "queue-"+orgID.String(), "P03 队列测试组织"); err != nil {
		t.Fatal(err)
	}
	if _, err = tx.Exec(ctx, `INSERT INTO app.users (id, auth_subject, display_name, state) VALUES ($1,$2,$3,'active')`, userID, "queue-user-"+userID.String(), "P03 队列测试用户"); err != nil {
		t.Fatal(err)
	}
	if _, err = tx.Exec(ctx, `INSERT INTO app.members (id, org_id, user_id, role, state) VALUES ($1,$2,$3,'admin','active')`, memberID, orgID, userID); err != nil {
		t.Fatal(err)
	}
	if _, err = tx.Exec(ctx, `INSERT INTO app.batches (id, org_id, kind, request_key, request_hash, created_by, selection, state) VALUES ($1,$2,'extract',$3,$4,$5,'{}','created')`, batchID, orgID, "queue-"+batchID.String(), make([]byte, 32), memberID); err != nil {
		t.Fatal(err)
	}
	if _, err = tx.Exec(ctx, `INSERT INTO app.steps (id, org_id, batch_id, step_key, kind, executor, required_capability, state, input) VALUES ($1,$2,$3,'queue-step','extract','cloud',NULL,'queued','{}')`, stepID, orgID, batchID); err != nil {
		t.Fatal(err)
	}
	if err = tx.QueryRow(ctx, `SELECT id FROM app.outbox_events WHERE org_id=$1 AND step_id=$2`, orgID, stepID).Scan(&eventID); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	return eventID
}

func cleanupOutboxEvent(t *testing.T, ctx context.Context, pool *pgxpool.Pool, orgID, userID uuid.UUID, eventIDs ...uuid.UUID) {
	t.Helper()
	tx, err := pool.Begin(ctx)
	if err != nil {
		t.Errorf("清理队列测试组织失败: %v", err)
		return
	}
	defer tx.Rollback(ctx)
	if _, err = tx.Exec(ctx, `SELECT set_config('app.org_id', $1, true)`, orgID.String()); err != nil {
		t.Errorf("设置队列测试组织上下文失败: %v", err)
		return
	}
	for _, eventID := range eventIDs {
		if _, err = tx.Exec(ctx, `DELETE FROM app.outbox_events WHERE id=$1`, eventID); err != nil {
			t.Errorf("清理队列 Outbox 事件失败: %v", err)
			return
		}
	}
	for _, query := range []string{
		`DELETE FROM app.task_events WHERE org_id=$1`, `DELETE FROM app.step_attempts WHERE org_id=$1`, `DELETE FROM app.steps WHERE org_id=$1`,
		`DELETE FROM app.batches WHERE org_id=$1`,
		`DELETE FROM app.members WHERE org_id=$1`,
	} {
		if _, err = tx.Exec(ctx, query, orgID); err != nil {
			t.Errorf("清理队列测试数据失败: %v", err)
			return
		}
	}
	if _, err = tx.Exec(ctx, `DELETE FROM app.users WHERE id=$1`, userID); err != nil {
		t.Errorf("清理队列测试用户失败: %v", err)
		return
	}
	if _, err = tx.Exec(ctx, `DELETE FROM app.organizations WHERE id=$1`, orgID); err != nil {
		t.Errorf("清理队列测试组织失败: %v", err)
		return
	}
	if err := tx.Commit(ctx); err != nil {
		t.Errorf("提交队列测试清理失败: %v", err)
	}
}

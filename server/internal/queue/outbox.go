// Package queue 负责把数据库 Outbox 可靠投递到 Redis/Asynq。
package queue

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/hibiken/asynq"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/redis/go-redis/v9"

	"tapams/server/internal/db"
)

const (
	QueueName      = "tapams"
	TaskTypeOutbox = "tapams:outbox"
)

// Envelope 是进入 Asynq 的最小事件信封。业务载荷仍由具体执行器解释。
type Envelope struct {
	EventID  string          `json:"event_id"`
	OrgID    string          `json:"org_id"`
	StepID   string          `json:"step_id"`
	EventKey string          `json:"event_key"`
	Kind     string          `json:"kind"`
	Payload  json.RawMessage `json:"payload"`
}

type PublisherConfig struct {
	BatchSize  int32
	LockFor    time.Duration
	Interval   time.Duration
	MaxRetries int
	Timeout    time.Duration
	Retention  time.Duration
	UniqueFor  time.Duration
}

func (c PublisherConfig) normalized() PublisherConfig {
	if c.BatchSize <= 0 || c.BatchSize > 500 {
		c.BatchSize = 50
	}
	if c.LockFor <= 0 {
		c.LockFor = 60 * time.Second
	}
	if c.Interval <= 0 {
		c.Interval = 2 * time.Second
	}
	if c.MaxRetries <= 0 || c.MaxRetries > 100 {
		c.MaxRetries = 25
	}
	if c.Timeout <= 0 {
		c.Timeout = 15 * time.Minute
	}
	if c.Retention <= 0 {
		c.Retention = 24 * time.Hour
	}
	if c.UniqueFor <= 0 {
		c.UniqueFor = 24 * time.Hour
	}
	return c
}

type Publisher struct {
	pool   *pgxpool.Pool
	client *asynq.Client
	config PublisherConfig
}

func NewPublisher(pool *pgxpool.Pool, redisClient redis.UniversalClient, config PublisherConfig) *Publisher {
	return &Publisher{pool: pool, client: asynq.NewClientFromRedisClient(redisClient), config: config.normalized()}
}

// PublishOnce 原子领取一批 Outbox 事件并逐条进入 Asynq。
// Redis 暂时不可用时，已领取但未入队的事件会释放并安排退避重试。
func (p *Publisher) PublishOnce(ctx context.Context) (int, error) {
	if p == nil || p.pool == nil || p.client == nil {
		return 0, errors.New("队列发布器未初始化")
	}
	claimKey := uuid.New()
	rows, err := db.New(p.pool).ClaimOutboxEvents(ctx, db.ClaimOutboxEventsParams{
		PageSize: p.config.BatchSize, LockSeconds: int32(p.config.LockFor / time.Second), ClaimKey: uuidParam(claimKey),
	})
	if err != nil {
		return 0, fmt.Errorf("领取 Outbox 事件失败: %w", err)
	}
	var firstErr error
	published := 0
	for _, row := range rows {
		if err := p.publishOne(ctx, claimKey, row); err != nil {
			if firstErr == nil {
				firstErr = err
			}
			continue
		}
		published++
	}
	return published, firstErr
}

func (p *Publisher) publishOne(ctx context.Context, claimKey uuid.UUID, row db.ClaimOutboxEventsRow) error {
	envelope := Envelope{
		EventID: uuid.UUID(row.ID.Bytes).String(), OrgID: uuid.UUID(row.OrgID.Bytes).String(), StepID: uuid.UUID(row.StepID.Bytes).String(),
		EventKey: row.EventKey, Kind: row.Kind, Payload: json.RawMessage(row.Payload),
	}
	payload, err := json.Marshal(envelope)
	if err != nil {
		return p.release(ctx, claimKey, row, "Outbox 载荷编码失败")
	}
	task := asynq.NewTask(TaskTypeOutbox, payload,
		asynq.TaskID(taskID(row.ID)), asynq.Queue(QueueName),
		asynq.MaxRetry(p.config.MaxRetries), asynq.Timeout(p.config.Timeout),
		asynq.Retention(p.config.Retention), asynq.Unique(p.config.UniqueFor))
	_, err = p.client.EnqueueContext(ctx, task)
	if err != nil && !errors.Is(err, asynq.ErrTaskIDConflict) && !errors.Is(err, asynq.ErrDuplicateTask) {
		return p.release(ctx, claimKey, row, "Asynq 入队失败: "+sanitizeError(err))
	}
	changed, markErr := db.New(p.pool).MarkOutboxSent(ctx, db.MarkOutboxSentParams{ID: row.ID, ClaimKey: uuidParam(claimKey)})
	if markErr != nil {
		return fmt.Errorf("确认 Outbox 事件失败: %w", markErr)
	}
	if !changed {
		return errors.New("Outbox 事件认领已失效")
	}
	return nil
}

func (p *Publisher) release(ctx context.Context, claimKey uuid.UUID, row db.ClaimOutboxEventsRow, reason string) error {
	delay := retryDelay(row.SendCount)
	changed, err := db.New(p.pool).ReleaseOutboxEvent(ctx, db.ReleaseOutboxEventParams{
		ID: row.ID, ClaimKey: uuidParam(claimKey), Error: reason, DelaySeconds: int32(delay / time.Second),
	})
	if err != nil {
		return fmt.Errorf("释放 Outbox 事件失败: %w", err)
	}
	if !changed {
		return errors.New("Outbox 事件释放时认领已失效")
	}
	return errors.New(reason)
}

// Run 持续扫描 Outbox。单次 Redis/数据库失败只记录并等待下一轮，不会停止 Worker。
func (p *Publisher) Run(ctx context.Context) error {
	ticker := time.NewTicker(p.config.Interval)
	defer ticker.Stop()
	for {
		if err := Recover(ctx, p.pool); err != nil && ctx.Err() == nil {
			slog.Warn("任务恢复失败", "error", err)
		}
		if _, err := p.PublishOnce(ctx); err != nil && !errors.Is(err, context.Canceled) {
			slog.Warn("Outbox 投递轮次失败", "error", err)
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-ticker.C:
		}
	}
}

func taskID(id pgtype.UUID) string { return "outbox:" + uuid.UUID(id.Bytes).String() }

func uuidParam(id uuid.UUID) pgtype.UUID { return pgtype.UUID{Bytes: id, Valid: id != uuid.Nil} }

func retryDelay(sendCount int32) time.Duration {
	count := int(sendCount)
	if count < 1 {
		count = 1
	}
	seconds := math.Pow(2, float64(min(count-1, 8))) * 5
	if seconds > 300 {
		seconds = 300
	}
	return time.Duration(seconds) * time.Second
}

func sanitizeError(err error) string {
	return strings.Join(strings.Fields(err.Error()), " ")
}

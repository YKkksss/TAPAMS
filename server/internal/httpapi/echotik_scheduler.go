package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"os"
	"strconv"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"

	"tapams/server/internal/assets"
	"tapams/server/internal/db"
)

const (
	defaultEchoTikSchedulerInterval = 30 * time.Second
	echoTikSchedulerLockClass       = int64(39131)
)

type echoTikScheduledStrategy struct {
	id        uuid.UUID
	createdBy uuid.UUID
	config    echoTikStrategyConfig
	updatedAt time.Time
}

type echoTikScheduledRun struct {
	org         uuid.UUID
	strategyID  uuid.UUID
	runID       uuid.UUID
	config      echoTikStrategyConfig
	credentials echoTikCredentials
}

// RunEchoTikScheduler 在 Worker 中持续扫描到期的 EchoTik 策略。
// 每次创建任务都在组织事务中完成，外部采集请求在事务提交后异步执行。
func RunEchoTikScheduler(ctx context.Context, pool *pgxpool.Pool, assetService *assets.Service) error {
	interval := echoTikSchedulerInterval()
	slog.Info("EchoTik 定时调度器已启动", "interval_seconds", int(interval/time.Second))
	ticker := time.NewTicker(interval)
	defer ticker.Stop()

	for {
		if err := scheduleEchoTikOnce(ctx, pool, assetService); err != nil && !errors.Is(err, context.Canceled) {
			slog.Warn("EchoTik 定时调度轮次失败", "error", err)
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-ticker.C:
		}
	}
}

func echoTikSchedulerInterval() time.Duration {
	value := os.Getenv("ECHOTIK_SCHEDULER_INTERVAL_SECONDS")
	if value == "" {
		return defaultEchoTikSchedulerInterval
	}
	seconds, err := strconv.Atoi(value)
	if err != nil || seconds < 10 || seconds > 3600 {
		return defaultEchoTikSchedulerInterval
	}
	return time.Duration(seconds) * time.Second
}

func scheduleEchoTikOnce(ctx context.Context, pool *pgxpool.Pool, assetService *assets.Service) error {
	started := time.Now()
	orgIDs, err := listEchoTikOrganizations(ctx, pool)
	if err != nil {
		return err
	}
	slog.Debug("EchoTik 定时调度扫描开始", "organizations", len(orgIDs))
	for _, orgID := range orgIDs {
		if err := scheduleEchoTikOrganization(ctx, pool, orgID, assetService); err != nil && !errors.Is(err, context.Canceled) {
			slog.Warn("EchoTik 组织调度失败", "organization_id", orgID, "error", err)
		}
	}
	slog.Debug("EchoTik 定时调度扫描完成", "organizations", len(orgIDs), "duration_ms", time.Since(started).Milliseconds())
	return nil
}

func listEchoTikOrganizations(ctx context.Context, pool *pgxpool.Pool) ([]uuid.UUID, error) {
	rows, err := pool.Query(ctx, `SELECT id FROM app.organizations`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := make([]uuid.UUID, 0)
	for rows.Next() {
		var id pgtype.UUID
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		if id.Valid && id.Bytes != uuid.Nil {
			result = append(result, uuid.UUID(id.Bytes))
		}
	}
	return result, rows.Err()
}

func scheduleEchoTikOrganization(ctx context.Context, pool *pgxpool.Pool, orgID uuid.UUID, assetService *assets.Service) error {
	tx, err := pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)

	queries := db.New(tx)
	if err := queries.BindOrganization(ctx, orgID.String()); err != nil {
		return err
	}
	rows, err := tx.Query(ctx, `
		SELECT id, config, created_by, updated_at
		FROM app.echotik_strategies
		WHERE enabled AND config->>'schedule_enabled' = 'true'
		ORDER BY updated_at, id`)
	if err != nil {
		return err
	}
	strategies := make([]echoTikScheduledStrategy, 0)
	for rows.Next() {
		var id, createdBy pgtype.UUID
		var raw []byte
		var updatedAt pgtype.Timestamptz
		if err := rows.Scan(&id, &raw, &createdBy, &updatedAt); err != nil {
			rows.Close()
			return err
		}
		var cfg echoTikStrategyConfig
		if err := json.Unmarshal(raw, &cfg); err != nil {
			slog.Warn("EchoTik 策略配置无法解析", "organization_id", orgID, "strategy_id", id, "error", err)
			continue
		}
		cfg, err = normalizeEchoTikConfig(cfg)
		if err != nil {
			slog.Warn("EchoTik 策略配置无效", "organization_id", orgID, "strategy_id", id, "error", err)
			continue
		}
		if !id.Valid || !createdBy.Valid || !updatedAt.Valid {
			slog.Warn("EchoTik 策略缺少必要字段", "organization_id", orgID)
			continue
		}
		strategies = append(strategies, echoTikScheduledStrategy{id: uuid.UUID(id.Bytes), createdBy: uuid.UUID(createdBy.Bytes), config: cfg, updatedAt: updatedAt.Time})
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}

	vault, err := newCredentialVault(os.Getenv("TAPAMS_CREDENTIAL_KEY"))
	if err != nil {
		return err
	}
	runs := make([]echoTikScheduledRun, 0, len(strategies))
	now := time.Now()
	for _, strategy := range strategies {
		if err := lockEchoTikStrategy(ctx, tx, strategy.id); err != nil {
			return err
		}
		var active bool
		var lastCreatedAt time.Time
		err := tx.QueryRow(ctx, `
			SELECT EXISTS (
				SELECT 1 FROM app.echotik_collection_runs
				WHERE org_id=$1 AND strategy_id=$2 AND state IN ('queued','running')
			), COALESCE(MAX(created_at), $3)
			FROM app.echotik_collection_runs
			WHERE org_id=$1 AND strategy_id=$2`, orgID, strategy.id, strategy.updatedAt).Scan(&active, &lastCreatedAt)
		if err != nil {
			return err
		}
		if !echoTikScheduleDue(now, lastCreatedAt, time.Duration(strategy.config.ScheduleIntervalMinutes)*time.Minute, active) {
			continue
		}
		credentials, err := loadEchoTikCredentialsFromQueries(ctx, queries, pgtype.UUID{Bytes: orgID, Valid: true}, vault)
		if err != nil {
			slog.Warn("EchoTik 定时任务缺少有效凭据", "organization_id", orgID, "strategy_id", strategy.id, "error", err)
			continue
		}
		configBytes, err := json.Marshal(strategy.config)
		if err != nil {
			return err
		}
		run, err := queries.CreateEchoTikRun(ctx, pgtype.UUID{Bytes: uuid.New(), Valid: true}, pgtype.UUID{Bytes: orgID, Valid: true}, pgtype.UUID{Bytes: strategy.id, Valid: true}, pgtype.UUID{Bytes: strategy.createdBy, Valid: true}, configBytes)
		if err != nil {
			return err
		}
		runs = append(runs, echoTikScheduledRun{org: orgID, strategyID: strategy.id, runID: uuid.UUID(run.ID.Bytes), config: strategy.config, credentials: credentials})
		slog.Info("EchoTik 定时任务已创建", "organization_id", orgID, "strategy_id", strategy.id, "run_id", uuid.UUID(run.ID.Bytes))
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	for _, run := range runs {
		run := run
		go func() {
			slog.Info("EchoTik 定时任务开始执行", "organization_id", run.org, "strategy_id", run.strategyID, "run_id", run.runID)
			executeEchoTik(ctx, pool, run.org, run.runID, run.strategyID, run.config, run.credentials, assetService)
			slog.Info("EchoTik 定时任务执行结束", "organization_id", run.org, "strategy_id", run.strategyID, "run_id", run.runID)
		}()
	}
	return nil
}

func lockEchoTikStrategy(ctx context.Context, tx pgx.Tx, strategyID uuid.UUID) error {
	_, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtextextended($1, $2))`, strategyID.String(), echoTikSchedulerLockClass)
	return err
}

func echoTikScheduleDue(now, lastRun time.Time, interval time.Duration, active bool) bool {
	return !active && !now.Before(lastRun.Add(interval))
}

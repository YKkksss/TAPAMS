// Package platform 管理 API 和 Worker 共用的服务连接。
package platform

import (
	"context"
	"errors"
	"os"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/redis/go-redis/v9"

	"tapams/server/internal/db"
)

type Services struct {
	Postgres *pgxpool.Pool
	Redis    *redis.Client
}

func Open(ctx context.Context) (*Services, error) {
	if os.Getenv("DATABASE_URL") == "" {
		return nil, errors.New("必须设置 DATABASE_URL")
	}
	opts, err := redis.ParseURL(os.Getenv("REDIS_URL"))
	if err != nil {
		return nil, errors.New("请设置有效的 REDIS_URL")
	}
	opts.ContextTimeoutEnabled = true
	pool, err := pgxpool.New(ctx, os.Getenv("DATABASE_URL"))
	if err != nil {
		return nil, errors.New("DATABASE_URL 配置无效")
	}
	return &Services{Postgres: pool, Redis: redis.NewClient(opts)}, nil
}

func (s *Services) Close() {
	s.Postgres.Close()
	_ = s.Redis.Close()
}

func (s *Services) Ready(ctx context.Context) error {
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	ready, err := db.New(s.Postgres).SchemaReady(ctx)
	if err != nil {
		return errors.New("PostgreSQL 不可用")
	}
	if !ready {
		return errors.New("缺少 app 模式，请执行迁移或检查权限")
	}
	if err := s.Redis.Ping(ctx).Err(); err != nil {
		return errors.New("Redis 不可用")
	}
	return nil
}

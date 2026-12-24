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
	"tapams/server/internal/storage"
)

type Services struct {
	Postgres *pgxpool.Pool
	Redis    *redis.Client
	Storage  *storage.Store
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
	storageConfig, err := storage.ConfigFromEnv()
	if err != nil {
		pool.Close()
		return nil, err
	}
	objectStore, err := storage.New(ctx, storageConfig)
	if err != nil {
		pool.Close()
		return nil, err
	}
	if storageConfig.AutoCreate {
		var bucketErr error
		for attempt := 0; attempt < 15; attempt++ {
			bucketErr = objectStore.EnsureBucket(ctx)
			if bucketErr == nil {
				break
			}
			select {
			case <-ctx.Done():
			case <-time.After(time.Second):
			}
		}
		if bucketErr != nil {
			pool.Close()
			return nil, errors.New("无法创建对象存储桶")
		}
	}
	return &Services{Postgres: pool, Redis: redis.NewClient(opts), Storage: objectStore}, nil
}

func (s *Services) Close() {
	s.Postgres.Close()
	_ = s.Redis.Close()
}

func (s *Services) Ready(ctx context.Context) error {
	// 对象存储偶发需要几秒完成 HeadBucket，给有限重试留出时间。
	ctx, cancel := context.WithTimeout(ctx, 8*time.Second)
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
	if s.Storage == nil || s.Storage.Ready(ctx) != nil {
		return errors.New("对象存储不可用")
	}
	return nil
}

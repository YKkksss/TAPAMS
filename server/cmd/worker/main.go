package main

import (
	"context"
	"errors"
	"log/slog"
	"os"
	"strconv"

	"github.com/hibiken/asynq"

	"tapams/server/internal/platform"
)

func main() {
	if err := run(); err != nil {
		slog.Error("Worker 退出", "error", err)
		os.Exit(1)
	}
}

func run() error {
	concurrency := 4
	if v := os.Getenv("WORKER_CONCURRENCY"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 1 || n > 128 {
			return errors.New("WORKER_CONCURRENCY 必须是 1 至 128 的整数")
		}
		concurrency = n
	}
	ctx := context.Background()
	services, err := platform.Open(ctx)
	if err != nil {
		return err
	}
	defer services.Close()
	if err := services.Ready(ctx); err != nil {
		return err
	}
	server := asynq.NewServerFromRedisClient(services.Redis, asynq.Config{
		Concurrency: concurrency, Queues: map[string]int{"tapams": 1},
	})
	mux := asynq.NewServeMux()
	mux.HandleFunc("system:probe", func(ctx context.Context, _ *asynq.Task) error {
		if err := services.Ready(ctx); err != nil {
			return err
		}
		slog.Info("队列探测通过")
		return nil
	})
	return server.Run(mux)
}

package main

import (
	"context"
	"errors"
	"log/slog"
	"os"
	"strconv"

	"github.com/hibiken/asynq"

	"tapams/server/internal/creative"
	"tapams/server/internal/assets"
	"tapams/server/internal/httpapi"
	"tapams/server/internal/platform"
	"tapams/server/internal/queue"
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
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	services, err := platform.Open(ctx)
	if err != nil {
		return err
	}
	defer services.Close()
	if err := services.Ready(ctx); err != nil {
		return err
	}
	publisher := queue.NewPublisher(services.Postgres, services.Redis, queue.PublisherConfig{})
	// 创作队列统一读取组织内的真实生图凭据。
	go creative.RunQueue(ctx, services.Postgres, services.Storage, httpapi.StudioProvider)
	go func() {
		if err := publisher.Run(ctx); err != nil && !errors.Is(err, context.Canceled) {
			slog.Error("Outbox 发布器退出", "error", err)
		}
	}()
	go func() {
		if err := httpapi.RunEchoTikScheduler(ctx, services.Postgres, assets.New(services.Storage)); err != nil && !errors.Is(err, context.Canceled) {
			slog.Error("EchoTik 定时调度器退出", "error", err)
		}
	}()
	server := asynq.NewServerFromRedisClient(services.Redis, asynq.Config{
		Concurrency: concurrency, Queues: map[string]int{"tapams": 1},
	})
	mux := asynq.NewServeMux()
	consumer := queue.Consumer{Pool: services.Postgres}
	mux.HandleFunc(queue.TaskTypeOutbox, consumer.Process)
	mux.HandleFunc("system:probe", func(ctx context.Context, _ *asynq.Task) error {
		if err := services.Ready(ctx); err != nil {
			return err
		}
		slog.Info("队列探测通过")
		return nil
	})
	err = server.Run(mux)
	cancel()
	return err
}

package main

import (
	"context"
	"errors"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/gin-gonic/gin"

	"tapams/server/internal/assets"
	"tapams/server/internal/compliance"
	"tapams/server/internal/creative"
	"tapams/server/internal/designs"
	"tapams/server/internal/events"
	"tapams/server/internal/httpapi"
	"tapams/server/internal/identity"
	"tapams/server/internal/platform"
	"tapams/server/internal/tasks"
)

func main() {
	if err := run(); err != nil {
		slog.Error("API 退出", "error", err)
		os.Exit(1)
	}
}

func run() error {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	key, err := identity.LoadKey()
	if err != nil {
		return err
	}
	services, err := platform.Open(ctx)
	if err != nil {
		return err
	}
	defer services.Close()
	addr := os.Getenv("HTTP_ADDR")
	if addr == "" {
		addr = "127.0.0.1:8080"
	}
	gin.SetMode(gin.ReleaseMode)
	auth := identity.New(services.Postgres, key)
	// 只有 API 进程持有凭据解密权限，付费队列与 HTTP 请求生命周期分离。
	go creative.RunQueue(ctx, services.Postgres, services.Storage, httpapi.StudioProvider)
	// 抠图前置的单图/正反面识别在独立后台队列执行，避免阻塞提交请求。
	go httpapi.RunCollectQueue(ctx, services.Postgres, assets.New(services.Storage), services.Redis)
	go httpapi.RunExtractionAnalysisQueue(ctx, services.Postgres, services.Storage, assets.New(services.Storage))
	server := &http.Server{
		BaseContext: func(net.Listener) context.Context { return ctx },
		Addr:        addr, Handler: httpapi.RouterWithTasksAndEventsAndDesignsAndCompliance(services.Ready, auth, assets.New(services.Storage), tasks.New(), events.New(auth), designs.New(services.Storage), compliance.New(), services.Redis),
		ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 30 * time.Second,
		WriteTimeout: 30 * time.Second, IdleTimeout: 60 * time.Second,
	}
	done := make(chan error, 1)
	go func() {
		slog.Info("启动 API", "addr", addr)
		done <- server.ListenAndServe()
	}()
	select {
	case err := <-done:
		if errors.Is(err, http.ErrServerClosed) {
			return nil
		}
		return err
	case <-ctx.Done():
		shutdown, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		return server.Shutdown(shutdown)
	}
}

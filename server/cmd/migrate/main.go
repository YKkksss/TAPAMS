package main

import (
	"context"
	"database/sql"
	"errors"
	"log/slog"
	"os"
	"time"

	_ "github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"

	"tapams/server/db/migrations"
)

func main() {
	if err := run(); err != nil {
		slog.Error("数据库迁移失败", "error", err)
		os.Exit(1)
	}
}

func run() error {
	url := os.Getenv("DATABASE_URL")
	if url == "" {
		return errors.New("必须设置 DATABASE_URL")
	}
	db, err := sql.Open("pgx", url)
	if err != nil {
		return errors.New("无法初始化 PostgreSQL")
	}
	defer db.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	if err := db.PingContext(ctx); err != nil {
		return errors.New("无法连接 PostgreSQL，请检查 DATABASE_URL 和服务状态")
	}
	runner, err := goose.NewProvider(goose.DialectPostgres, db, migrations.Files)
	if err != nil {
		return err
	}
	applied, err := runner.Up(ctx)
	if err != nil {
		return err
	}
	slog.Info("数据库迁移完成", "applied", len(applied))
	return nil
}

package httpapi

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"tapams/server/internal/assets"
	"tapams/server/internal/creative"
	"tapams/server/internal/db"
	"tapams/server/internal/identity"
	"tapams/server/internal/storage"
)

// RunExtractionAnalysisQueue 领取抠图前置分析步骤，并在分析完成后推进真实抠图队列。
// 通用 AI 凭据只在 API 进程中解密，因此该队列与需要付费凭据的创作队列分开运行。
func RunExtractionAnalysisQueue(ctx context.Context, pool *pgxpool.Pool, store *storage.Store, assetService *assets.Service) {
	for ctx.Err() == nil {
		worked := false
		orgs, err := db.New(pool).RuntimeOrganizations(ctx)
		if err == nil {
			for _, rawOrg := range orgs {
				org := uuid.UUID(rawOrg.Bytes)
				work, takeErr := takeExtractionAnalysis(ctx, pool, org)
				if errors.Is(takeErr, pgx.ErrNoRows) {
					continue
				}
				if takeErr != nil {
					slog.Warn("抠图前置分析领取失败", "error", takeErr)
					continue
				}
				worked = true
				if processErr := processExtractionAnalysis(ctx, pool, store, assetService, work); processErr != nil {
					slog.Warn("抠图前置分析处理失败", "batch", work.Batch, "error", processErr)
				}
			}
		}
		if !worked {
			select {
			case <-ctx.Done():
				return
			case <-time.After(2 * time.Second):
			}
		}
	}
}

func takeExtractionAnalysis(ctx context.Context, pool *pgxpool.Pool, org uuid.UUID) (db.CreativeWork, error) {
	var work db.CreativeWork
	err := pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
		q := db.New(tx)
		if err := q.BindOrganization(ctx, org.String()); err != nil {
			return err
		}
		var err error
		work, err = q.TakeExtractionAnalysis(ctx, org)
		return err
	})
	return work, err
}

func processExtractionAnalysis(ctx context.Context, pool *pgxpool.Pool, store *storage.Store, assetService *assets.Service, work db.CreativeWork) error {
	return pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
		q := db.New(tx)
		if err := q.BindOrganization(ctx, work.Org.String()); err != nil {
			return err
		}
		if len(work.Input.Faces) != 1 || work.Input.Faces[0].Asset == uuid.Nil || work.Input.Source == nil {
			reason := "抠图分析任务参数不完整"
			return q.FailExtractionAnalysis(ctx, work, reason)
		}
		var settings creative.Settings
		if err := json.Unmarshal(work.Settings, &settings); err != nil || strings.TrimSpace(settings.ProductID) == "" {
			reason := "抠图分析任务设置无效"
			return q.FailExtractionAnalysis(ctx, work, reason)
		}
		data, mimeType, err := readExtractionAsset(ctx, q, store, work.Org, work.Input.Faces[0].Asset)
		if err != nil {
			return q.FailExtractionAnalysis(ctx, work, "参考图片读取失败："+err.Error())
		}
		sc := identity.NewBackgroundScope(q, work.Org, work.Member)
		panels, err := prepareExtractionPanels(ctx, sc, assetService, *work.Input.Source, work.Input.Faces[0].Asset, data, mimeType, settings.ProductID)
		if err != nil {
			// prepareExtractionPanels 已经把成功/失败分析记录写入同一事务；保留该记录并结束步骤。
			return q.FailExtractionAnalysis(ctx, work, err.Error())
		}
		faces := make([]db.CreativeFace, 0, len(panels))
		for _, panel := range panels {
			faces = append(faces, db.CreativeFace{Side: panel.Side, Asset: panel.Asset, Reference: work.Input.Faces[0].Reference, Placement: panel.Placement})
		}
		mode := "front"
		if len(faces) == 2 {
			mode = "pair"
		}
		input := db.CreativeInput{Source: work.Input.Source, Label: work.Input.Label, Mode: mode, Faces: faces, Slot: 1}
		return q.PromoteExtractionAnalysis(ctx, work, input)
	})
}

func readExtractionAsset(ctx context.Context, q *db.Queries, store *storage.Store, org, assetID uuid.UUID) ([]byte, string, error) {
	row, err := q.GetAssetObject(ctx, db.GetAssetObjectParams{OrgID: pgUUID(org), ID: pgUUID(assetID)})
	if err != nil {
		return nil, "", err
	}
	if row.State != "ready" || row.SizeBytes.Int64 <= 0 || row.SizeBytes.Int64 > 64*1024*1024 {
		return nil, "", errors.New("对象尚未准备完成或超出大小限制")
	}
	object, err := store.Open(ctx, row.ObjectKey)
	if err != nil {
		return nil, "", err
	}
	defer object.Body.Close()
	data, err := io.ReadAll(io.LimitReader(object.Body, row.SizeBytes.Int64+1))
	if err != nil || int64(len(data)) != row.SizeBytes.Int64 {
		return nil, "", errors.New("对象读取不完整")
	}
	digest := sha256.Sum256(data)
	if !bytes.Equal(digest[:], row.Sha256) {
		return nil, "", errors.New("对象完整性校验失败")
	}
	mimeType := strings.TrimSpace(row.MimeType.String)
	if mimeType == "" {
		mimeType = "image/png"
	}
	return data, mimeType, nil
}

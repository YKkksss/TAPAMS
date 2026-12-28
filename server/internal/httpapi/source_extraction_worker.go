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
				// 独立事务衔接已入库的抠图，裂变登记失败不会回滚付费抠图结果。
				queued := false
				queueErr := pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
					q := db.New(tx)
					if err := q.BindOrganization(ctx, org.String()); err != nil {
						return err
					}
					var err error
					queued, err = creative.QueueManualVariation(ctx, q, org)
					return err
				})
				if queueErr != nil {
					slog.Warn("自主上传裂变登记失败", "error", queueErr)
				} else if queued {
					worked = true
				}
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
	return runExtractionAnalysisWithFallback(
		func() (string, error) {
			var failReason string
			err := pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
				q := db.New(tx)
				if err := q.BindOrganization(ctx, work.Org.String()); err != nil {
					return err
				}
				if len(work.Input.Faces) != 1 || work.Input.Faces[0].Asset == uuid.Nil || work.Input.Source == nil {
					failReason = "抠图分析任务参数不完整"
					return q.FailExtractionAnalysis(ctx, work, failReason)
				}
				var settings creative.Settings
				if err := json.Unmarshal(work.Settings, &settings); err != nil || strings.TrimSpace(settings.ProductID) == "" {
					failReason = "抠图分析任务设置无效"
					return q.FailExtractionAnalysis(ctx, work, failReason)
				}
				data, mimeType, err := readExtractionAsset(ctx, q, store, work.Org, work.Input.Faces[0].Asset)
				if err != nil {
					failReason = "参考图片读取失败：" + err.Error()
					return q.FailExtractionAnalysis(ctx, work, failReason)
				}
				sc := identity.NewBackgroundScope(q, work.Org, work.Member)
				panels, err := prepareExtractionPanels(ctx, sc, assetService, *work.Input.Source, work.Input.Faces[0].Asset, data, mimeType, settings.ProductID)
				if err != nil {
					// prepareExtractionPanels 正常业务失败时会把分析记录写入同一事务；
					// 先尝试在同一事务里标记步骤失败，若事务已因数据库异常中止，外层会开启新事务收尾。
					failReason = err.Error()
					return q.FailExtractionAnalysis(ctx, work, failReason)
				}
				inputs := buildExtractionStepInputs(work.Input, panels, work.Batch)
				if len(inputs) == 0 {
					failReason = "未识别到可以独立抠取的印花部位"
					return q.FailExtractionAnalysis(ctx, work, failReason)
				}
				return q.PromoteExtractionAnalysis(ctx, work, inputs)
			})
			return failReason, err
		},
		func(reason string) error {
			return failExtractionAnalysisFreshTx(ctx, pool, work, reason)
		},
	)
}

// runExtractionAnalysisWithFallback 执行前置分析事务；一旦事务本身出错或因数据库约束中止，
// 自动触发独立新事务将步骤收尾为 failed，避免步骤长期卡在 running/5%。
func runExtractionAnalysisWithFallback(runTx func() (string, error), failFresh func(reason string) error) error {
	failReason, err := runTx()
	if err == nil {
		return nil
	}
	reason := strings.TrimSpace(failReason)
	if reason == "" {
		reason = strings.TrimSpace(err.Error())
	}
	if reason == "" {
		reason = "抠图前置分析处理失败"
	}
	if fallbackErr := failFresh(reason); fallbackErr != nil {
		return errors.Join(err, fallbackErr)
	}
	return err
}

func failExtractionAnalysisFreshTx(ctx context.Context, pool *pgxpool.Pool, work db.CreativeWork, reason string) error {
	return pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
		q := db.New(tx)
		if err := q.BindOrganization(ctx, work.Org.String()); err != nil {
			return err
		}
		err := q.FailExtractionAnalysis(ctx, work, reason)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		return err
	})
}

// buildExtractionStepInputs 按识别出的展示区域派生独立抠图步骤。
// 每处印花都是独立步骤；同一张参考图的多个部位使用同一关联组。
func buildExtractionStepInputs(base db.CreativeInput, panels []creative.ExtractionPanel, batchIDs ...uuid.UUID) []db.CreativeInput {
	var batchID uuid.UUID
	if len(batchIDs) > 0 {
		batchID = batchIDs[0]
	}
	inputs := make([]db.CreativeInput, 0, len(panels))
	var ref *uuid.UUID
	if len(base.Faces) > 0 {
		ref = base.Faces[0].Reference
	}
	baseLabel := strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(base.Label), "AI 抠图 · "))
	if baseLabel == "" {
		baseLabel = "商品印花"
	}
	for index, panel := range panels {
		if panel.Asset == uuid.Nil {
			continue
		}
		side := panel.Side
		if side != "front" && side != "back" {
			side = "front"
		}
		label := baseLabel
		if panel.Region != nil {
			label = baseLabel + " · " + panel.Region.Part
		} else if len(panels) > 1 {
			if side == "back" {
				label = baseLabel + " · 背面"
			} else {
				label = baseLabel + " · 正面"
			}
		}
		var pairGroupID *uuid.UUID
		if len(panels) > 1 && batchID != uuid.Nil {
			value := batchID
			pairGroupID = &value
		}
		inputs = append(inputs, db.CreativeInput{
			Source:      base.Source,
			Label:       label,
			Mode:        side,
			Faces:       []db.CreativeFace{{Side: side, Asset: panel.Asset, Reference: ref, Region: panel.Region}},
			Slot:        index + 1,
			PairGroupID: pairGroupID,
		})
	}
	return inputs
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

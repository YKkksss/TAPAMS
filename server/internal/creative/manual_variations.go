package creative

import (
	"context"
	"errors"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"tapams/server/internal/db"
	"tapams/server/internal/identity"
)

func manualVariationSettings(batch uuid.UUID, versions []uuid.UUID, count int) Settings {
	return Settings{
		Key: batch, Mode: "variation", Versions: versions, Count: count, Model: "gpt-image-2",
		Width: 1024, Height: 1024, Strength: 60, Style: "保持原风格", Transparent: true,
	}
}

// 与手动快速裂变共用参数检查、配对、提示词和入库规则。这里仅登记任务，不直接发起付费请求。
func QueueManualVariation(ctx context.Context, q *db.Queries, org uuid.UUID) (bool, error) {
	batch, member, count, versions, err := q.NextManualVariation(ctx, org)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	sc := identity.NewBackgroundScope(q, org, member)
	settings := manualVariationSettings(batch, versions, count)
	_, err = create(ctx, sc, settings, "studio:auto:"+batch.String())
	if errors.Is(err, Invalid) {
		// 印花在排队期间可能被驳回或移除，停止自动重试，不能阻塞后续图片。
		err = sc.Audit(ctx, "generation.auto_blocked", "batch", batch, []byte("{}"))
	}
	return err == nil, err
}

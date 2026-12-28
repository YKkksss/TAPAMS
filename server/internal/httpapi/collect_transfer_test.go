package httpapi

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/google/uuid"
	m "tapams/server/internal/miaoshou"
)

func TestTransferPictures(t *testing.T) {
	sources := map[uuid.UUID]string{uuid.New(): "a", uuid.New(): "b", uuid.New(): "c"}
	for _, mode := range []string{"ok", "cancel", "unknown"} {
		ctx, cancel := context.WithCancel(context.Background())
		count := 0
		pics, ids, err := transferPictures(ctx, sources, time.Millisecond, func(context.Context, string) (m.PictureReceipt, error) {
			count++
			if mode == "cancel" {
				cancel()
			}
			if mode == "unknown" && count == 2 {
				return m.PictureReceipt{}, errors.New("unknown")
			}
			return m.PictureReceipt{ID: int64(count)}, nil
		})
		cancel()
		want := map[string]int{"ok": 3, "cancel": 1, "unknown": 1}[mode]
		if len(pics) != want || len(ids) != want || (err == nil) != (mode == "ok") || count != map[string]int{"ok": 3, "cancel": 1, "unknown": 2}[mode] {
			t.Fatalf("图片回执或停止位置错误 %s: %d %d %v", mode, count, len(ids), err)
		}
	}
}

package httpapi

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	m "tapams/server/internal/miaoshou"
)

// 只保存妙手返回的永久图片凭据，不保存下载签名。更换账号、稿件版本或传输资产后失效。
type pictureCheckpoint struct {
	Scope    string
	Expires  time.Time
	Receipts map[uuid.UUID]m.PictureReceipt
	Sources  map[uuid.UUID]uuid.UUID
	Reused   int
}

func newPictureCheckpoint(client m.Client, entries []collectEntry, job *collectJobRun) *pictureCheckpoint {
	first := entries[0]
	scope := fmt.Sprintf("%x", sha256.Sum256([]byte(fmt.Sprintf("%s|%s|%s|%s|%d", client.BaseURL, client.AppKey, first.shop.OrgID, first.target.Draft, first.target.Revision))))
	saved := &pictureCheckpoint{Scope: scope, Expires: time.Now().Add(24 * time.Hour), Receipts: map[uuid.UUID]m.PictureReceipt{}, Sources: map[uuid.UUID]uuid.UUID{}}
	for _, entry := range entries {
		for _, id := range entry.plan.pictures() {
			saved.Sources[id] = entry.plan.pictureSource(id)
		}
	}
	var old pictureCheckpoint
	if job == nil || json.Unmarshal(job.work.Saved, &old) != nil || old.Scope != scope || !old.Expires.After(time.Now()) {
		return saved
	}
	for id, source := range saved.Sources {
		p := old.Receipts[id]
		if old.Sources[id] == source && p.ID > 0 && p.Width > 0 && p.Height > 0 && strings.HasPrefix(p.Path, "https://") && !strings.ContainsAny(p.Path, "?#") {
			saved.Receipts[id] = p
		}
	}
	saved.Reused = len(saved.Receipts)
	if saved.Reused > 0 {
		saved.Expires = old.Expires
	}
	return saved
}

func transferCollectPictures(ctx context.Context, sources map[uuid.UUID]string, interval time.Duration, upload func(context.Context, string) (m.PictureReceipt, error), saved *pictureCheckpoint, job *collectJobRun) (map[uuid.UUID]m.PictureReceipt, map[uuid.UUID]string, error) {
	pictures := saved.Receipts
	ids := make(map[uuid.UUID]string)
	for id, picture := range pictures {
		ids[id] = strconv.FormatInt(picture.ID, 10)
	}
	report := func() error { return job.progress(ctx, "uploading", len(ids), len(sources), saved, 0) }
	if err := report(); err != nil {
		return pictures, ids, err
	}
	sent := false
	for id, link := range sources {
		if _, found := pictures[id]; found {
			continue
		}
		if sent {
			select {
			case <-ctx.Done():
				return pictures, ids, ctx.Err()
			case <-time.After(interval):
			}
		}
		if err := ctx.Err(); err != nil {
			return pictures, ids, err
		}
		picture, err := upload(ctx, link)
		if err != nil {
			return pictures, ids, err
		}
		sent = true
		pictures[id] = picture
		ids[id] = strconv.FormatInt(picture.ID, 10)
		if err := report(); err != nil {
			return pictures, ids, err
		}
	}
	return pictures, ids, nil
}

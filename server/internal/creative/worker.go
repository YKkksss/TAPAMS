package creative

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	_ "golang.org/x/image/webp"
	"image"
	_ "image/jpeg"
	"image/png"
	"io"
	"log/slog"
	"strings"
	"tapams/server/internal/db"
	"tapams/server/internal/storage"
	"time"
)

// 创作 Worker 统一调用真实生图服务，并负责结果入库与回执恢复。
type Provider interface {
	Render(context.Context, Settings, db.CreativeInput, []image.Image) ([]image.Image, error)
}

var ErrReferenceAsset = errors.New("参考图资产不可读")

func within(ctx context.Context, pool *pgxpool.Pool, org uuid.UUID, fn func(*db.Queries) error) error {
	return pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
		q := db.New(tx)
		if err := q.BindOrganization(ctx, org.String()); err != nil {
			return err
		}
		return fn(q)
	})
}
func RunQueue(ctx context.Context, pool *pgxpool.Pool, store *storage.Store, credential func(context.Context, *db.Queries, uuid.UUID) *Suanzhou) {
	if credential == nil {
		return
	}
	for ctx.Err() == nil {
		orgs, err := db.New(pool).RuntimeOrganizations(ctx)
		worked := false
		if err == nil {
			for _, o := range orgs {
				org := uuid.UUID(o.Bytes)
				var w db.CreativeWork
				var provider Provider
				claimed := false
				err = within(ctx, pool, org, func(q *db.Queries) error {
					if credential != nil {
						batch, err := q.ExpirePaidCreative(ctx, org)
						if err == nil {
							return Refresh(ctx, q, org, batch)
						}
						if !errors.Is(err, pgx.ErrNoRows) {
							return err
						}
						// 凭据不可用时不要领取 waiting_external 任务。否则任务会被标记为
						// running，再以“参数无效”失败，用户只能看到误导性的错误。
						provider = credential(ctx, q, org)
						remote, ok := provider.(*Suanzhou)
						if !ok || remote == nil || strings.TrimSpace(remote.Key) == "" {
							return nil
						}
					}
					var e error
					w, e = q.TakeCreative(ctx, org)
					claimed = e == nil && w.Step != uuid.Nil
					return e
				})
				if errors.Is(err, pgx.ErrNoRows) {
					err = nil
					continue
				}
				if err != nil {
					break
				}
				if !claimed {
					continue
				}
				worked = true
				err = execute(ctx, pool, store, provider, w)
				if err != nil {
					break
				}
			}
		}
		if err != nil && ctx.Err() == nil {
			slog.Warn("创作任务处理异常，稍后恢复")
		}
		if !worked || err != nil {
			select {
			case <-ctx.Done():
				return
			case <-time.After(2 * time.Second):
			}
		}
	}
}
func readRef(ctx context.Context, pool *pgxpool.Pool, store *storage.Store, org, id uuid.UUID) (image.Image, error) {
	var row db.GetAssetObjectRow
	err := within(ctx, pool, org, func(q *db.Queries) error {
		var e error
		row, e = q.GetAssetObject(ctx, db.GetAssetObjectParams{OrgID: pg(org), ID: pg(id)})
		return e
	})
	if err != nil || row.State != "ready" || row.SizeBytes.Int64 > 32<<20 {
		return nil, ErrReferenceAsset
	}
	obj, err := store.Open(ctx, row.ObjectKey)
	if err != nil {
		return nil, err
	}
	defer obj.Body.Close()
	data, err := io.ReadAll(io.LimitReader(obj.Body, row.SizeBytes.Int64+1))
	sum := sha256.Sum256(data)
	if err != nil || !bytes.Equal(sum[:], row.Sha256) {
		return nil, ErrReferenceAsset
	}
	cfg, _, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || cfg.Width <= 0 || cfg.Height <= 0 || cfg.Width > 32000000/cfg.Height {
		return nil, ErrReferenceAsset
	}
	img, _, err := image.Decode(bytes.NewReader(data))
	return img, err
}

type outputFile struct {
	id    uuid.UUID
	key   string
	sha   [32]byte
	size  int
	alpha bool
}

// transparentBounds 根据最终 PNG 的非透明像素重新计算内容边界。AI 返回的画布
// 经常带有透明留白，记录这个边界后，后续贴图可以使用真实印花尺寸而不是整张画布。
func transparentBounds(img image.Image) (bbox [4]float64, visible, hasPartialAlpha bool) {
	b := img.Bounds()
	minX, minY, maxX, maxY := b.Max.X, b.Max.Y, b.Min.X, b.Min.Y
	for y := b.Min.Y; y < b.Max.Y; y++ {
		for x := b.Min.X; x < b.Max.X; x++ {
			_, _, _, a := img.At(x, y).RGBA()
			if a != 0 {
				visible = true
				if x < minX {
					minX = x
				}
				if y < minY {
					minY = y
				}
				if x+1 > maxX {
					maxX = x + 1
				}
				if y+1 > maxY {
					maxY = y + 1
				}
			}
			if a != 65535 {
				hasPartialAlpha = true
			}
		}
	}
	if !visible || b.Dx() <= 0 || b.Dy() <= 0 {
		return [4]float64{}, false, hasPartialAlpha
	}
	bbox = [4]float64{
		float64(minX-b.Min.X) / float64(b.Dx()),
		float64(minY-b.Min.Y) / float64(b.Dy()),
		float64(maxX-minX) / float64(b.Dx()),
		float64(maxY-minY) / float64(b.Dy()),
	}
	return bbox, true, hasPartialAlpha
}

func correctPlacement(raw json.RawMessage, bbox [4]float64) json.RawMessage {
	if len(raw) == 0 {
		return raw
	}
	var value map[string]any
	if json.Unmarshal(raw, &value) != nil {
		return raw
	}
	value["transparent_bbox"] = map[string]float64{"x": bbox[0], "y": bbox[1], "width": bbox[2], "height": bbox[3]}
	value["boundary_correction"] = map[string]any{
		"method":  "alpha_nontransparent_bounds",
		"applied": true,
	}
	encoded, err := json.Marshal(value)
	if err != nil {
		return raw
	}
	return encoded
}

func execute(parent context.Context, pool *pgxpool.Pool, store *storage.Store, provider Provider, w db.CreativeWork) error {
	start := time.Now()
	ctx, cancel := context.WithTimeout(parent, 18*time.Minute)
	defer cancel()
	var s Settings
	var files []outputFile
	out := &db.CreativeResult{}
	remote, paid := provider.(*Suanzhou)
	checking := w.Probe != nil
	faces := max(1, len(w.Input.Faces))
	if paid {
		if checking {
			remote.Submitted = true
			remote.requestID = w.Probe.RequestID
			w.Probe.Attempts++
		} else {
			w.Probe = &db.CreativeProbe{}
		}
		remote.save = func(items []receipt) {
			if !remote.freeze(w, items) {
				return
			}
			if err := within(ctx, pool, w.Org, func(q *db.Queries) error { return q.CheckpointCreative(ctx, w, *w.Probe) }); err != nil {
				slog.Warn("创作回执暂存失败", "step", w.Step)
			}
		}
	}
	produce := func() error {
		if json.Unmarshal(w.Settings, &s) != nil || !s.valid() {
			return Invalid
		}
		out.Width, out.Height = s.Width, s.Height
		var images []image.Image
		var err error
		if checking {
			if !paid || !remote.restore(w) {
				return Invalid
			}
			images, err = remote.recheck(ctx, s, faces)
		} else {
			refs := []image.Image{}
			for _, f := range w.Input.Faces {
				img, err := readRef(ctx, pool, store, w.Org, f.Asset)
				if err != nil {
					return err
				}
				refs = append(refs, img)
			}
			images, err = provider.Render(ctx, s, w.Input, refs)
		}
		if err != nil {
			return err
		}
		if len(images) != faces {
			return Invalid
		}
		resultWidth, resultHeight := 0, 0
		for i, img := range images {
			if img == nil || img.Bounds().Dx() <= 0 || img.Bounds().Dy() <= 0 || img.Bounds().Dx() > 32000000/img.Bounds().Dy() {
				return Invalid
			}
			if i == 0 {
				resultWidth, resultHeight = img.Bounds().Dx(), img.Bounds().Dy()
				out.Width, out.Height = resultWidth, resultHeight
			} else if img.Bounds().Dx() != resultWidth || img.Bounds().Dy() != resultHeight {
				return Invalid
			}
			alphaBBox, visible, alpha := transparentBounds(img)
			if !visible || alphaBBox[2] <= 0 || alphaBBox[3] <= 0 || alphaBBox[2]*alphaBBox[3] < 0.0001 {
				return Invalid
			}
			var data bytes.Buffer
			if err = png.Encode(&data, img); err != nil {
				return err
			}
			f := db.CreativeFace{Side: "front"}
			if len(w.Input.Faces) > 0 {
				f = w.Input.Faces[i]
			}
			if s.Mode == "extract" {
				f.Placement = correctPlacement(f.Placement, alphaBBox)
			}
			f.Asset = uuid.New()
			key := w.Org.String() + "/print_art/" + f.Asset.String() + ".png"
			if err = store.SavePNG(ctx, key, data.Bytes()); err != nil {
				return err
			}
			files = append(files, outputFile{f.Asset, key, sha256.Sum256(data.Bytes()), data.Len(), alpha})
			out.Faces = append(out.Faces, f)
		}
		if !complete(w.Input.Mode, out.Faces) {
			return Invalid
		}
		out.Elapsed = time.Since(start).Milliseconds()
		return nil
	}
	produceErr := produce()
	failed := produceErr != nil
	if parent.Err() != nil {
		return parent.Err()
	}
	if failed {
		for _, f := range files {
			_ = store.Delete(parent, f.key)
		}
		files = nil
		out = nil
	}
	return within(parent, pool, w.Org, func(q *db.Queries) error {
		state, reason := "succeeded", ""
		if failed {
			state, reason = "failed", "参考图读取、生成或保存失败"
			if produceErr != nil {
				reason += "：" + produceErr.Error()
			}
			if paid {
				w.Probe.RequestID = remote.requestID
				if remote.reason != "" {
					reason = remote.reason
				}
				if remote.Submitted {
					state = "uncertain"
					remote.freeze(w, remote.receipts)
					w.Probe.Scheduled = remote.again && len(w.Probe.Cipher) > 0 && w.Probe.Attempts < 6
					if len(w.Probe.Cipher) == 0 {
						reason += "。无完整回执，请核对算舟使用记录，勿重复提交"
					}
				}
			}
		}
		for _, f := range files {
			if err := q.SaveCreativeAsset(parent, w.Org, f.id, store.Bucket(), f.key, f.sha[:], f.size, out.Width, out.Height, f.alpha); err != nil {
				return err
			}
		}
		if err := q.FinishCreative(parent, w, out, state, reason); err != nil {
			return err
		}
		if !failed && (s.Mode == "variation" || s.Mode == "extract") {
			if _, err := q.AdoptCreative(parent, w.Org, w.Member, w.Batch, w.Step); err != nil {
				return err
			}
		}
		return Refresh(parent, q, w.Org, w.Batch)
	})
}

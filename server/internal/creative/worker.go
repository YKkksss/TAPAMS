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
	"image/color"
	_ "image/jpeg"
	"image/png"
	"io"
	"log/slog"
	"math"
	"strings"
	"tapams/server/internal/db"
	"tapams/server/internal/storage"
	"time"
)

// 同一候选共享参数和配色；模拟器仅做图形样本和参考图换色，不执行语义生图。
type Provider interface {
	Render(context.Context, Settings, db.CreativeInput, []image.Image) ([]image.Image, error)
}
var ErrReferenceAsset = errors.New("参考图资产不可读")
type Simulation struct{}

func (Simulation) Render(ctx context.Context, s Settings, in db.CreativeInput, refs []image.Image) ([]image.Image, error) {
	if s.Model != "simulation" || !s.valid() {
		return nil, ErrInvalidSettings
	}
	raw, _ := json.Marshal([]interface{}{s.Prompt, s.Negative, s.Style, s.Seed, in.Slot})
	digest := sha256.Sum256(raw)
	tint := color.NRGBA{digest[0], digest[1], digest[2], 255}
	out := []image.Image{}
	if len(refs) == 0 {
		refs = []image.Image{nil}
	}
	for _, ref := range refs {
		img := image.NewNRGBA(image.Rect(0, 0, s.Width, s.Height))
		scale := 1.0
		if ref != nil {
			scale = math.Min(float64(s.Width)/float64(ref.Bounds().Dx()), float64(s.Height)/float64(ref.Bounds().Dy()))
		}
		for y := 0; y < s.Height; y++ {
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			for x := 0; x < s.Width; x++ {
				dx, dy := x-s.Width/2, y-s.Height/2
				c := color.NRGBA{}
				if ref != nil {
					px, py := int(float64(dx)/scale)+ref.Bounds().Dx()/2, int(float64(dy)/scale)+ref.Bounds().Dy()/2
					if image.Pt(px, py).In(ref.Bounds()) {
						c = color.NRGBAModel.Convert(ref.At(px, py)).(color.NRGBA)
						blend := func(a, b uint8) uint8 { return uint8((int(a)*s.Strength + int(b)*(100-s.Strength)) / 100) }
						c.R, c.G, c.B = blend(c.R, tint.R), blend(c.G, tint.G), blend(c.B, tint.B)
					}
				} else {
					r := math.Hypot(float64(dx), float64(dy))
					a := math.Atan2(float64(dy), float64(dx))
					wave := math.Cos(a * float64(4+digest[3]%7))
					if r < 310+wave*110 && r > 70+wave*20 {
						c = tint
						if int(r+wave*40)%86 < 23 {
							c = color.NRGBA{255 - tint.R, 255 - tint.G, 255 - tint.B, 255}
						}
					}
				}
				if !s.Transparent && c.A == 0 {
					c = color.NRGBA{255, 255, 255, 255}
				}
				img.SetNRGBA(x, y, c)
			}
		}
		out = append(out, img)
	}
	return out, nil
}

func within(ctx context.Context, pool *pgxpool.Pool, org uuid.UUID, fn func(*db.Queries) error) error {
	return pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
		q := db.New(tx)
		if err := q.BindOrganization(ctx, org.String()); err != nil {
			return err
		}
		return fn(q)
	})
}
func Run(ctx context.Context, pool *pgxpool.Pool, store *storage.Store) {
	RunQueue(ctx, pool, store, nil)
}
func RunQueue(ctx context.Context, pool *pgxpool.Pool, store *storage.Store, credential func(context.Context, *db.Queries, uuid.UUID) *Suanzhou) {
	for ctx.Err() == nil {
		orgs, err := db.New(pool).RuntimeOrganizations(ctx)
		worked := false
		if err == nil {
			for _, o := range orgs {
				org := uuid.UUID(o.Bytes)
				var w db.CreativeWork
				var provider Provider = Simulation{}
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
					w, e = q.TakeCreative(ctx, org, credential != nil)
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
			var data bytes.Buffer
			if err = png.Encode(&data, img); err != nil {
				return err
			}
			f := db.CreativeFace{Side: "front"}
			if len(w.Input.Faces) > 0 {
				f = w.Input.Faces[i]
			}
			f.Asset = uuid.New()
			key := w.Org.String() + "/print_art/" + f.Asset.String() + ".png"
			visible, alpha := false, false
			for y := 0; y < resultHeight && !(visible && alpha); y++ {
				for x := 0; x < resultWidth; x++ {
					_, _, _, a := img.At(x, y).RGBA()
					visible = visible || a != 0
					alpha = alpha || a != 65535
				}
			}
			if !visible {
				return Invalid
			}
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

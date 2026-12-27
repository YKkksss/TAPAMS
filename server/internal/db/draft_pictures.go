package db

import (
	"encoding/json"

	"github.com/google/uuid"
)

// 图库仍按初稿图位保存，修订只记录各区域的有序引用。选色图沿用 sku_covers。
type PictureLayout struct {
	Main   []uuid.UUID `json:"main"`
	Detail []uuid.UUID `json:"detail"`
}

// SelectedPictures 只从本稿图库解析用途，不接受客户端另传颜色或图位。
// 允许暂存空选色位，由预检和最终组装分别检查在售颜色是否齐全。
func (r DraftRevision) SelectedPictures() ([]DraftImage, bool) {
	l := r.Layout
	if l == nil || len(l.Main) < 1 || len(l.Main) > 9 || l.Main[0] != r.Cover || l.Detail == nil || len(l.Detail) > 30 {
		return nil, false
	}
	var out []DraftImage
	pool := map[uuid.UUID]DraftImage{}
	fixed := map[uuid.UUID]bool{}
	chartFound := r.ChartCover == nil
	for _, img := range r.Images {
		var flags struct {
			Chart      bool `json:"size_chart"`
			Original   bool
			Placements []json.RawMessage
		}
		if img.Slot == uuid.Nil || img.Asset == uuid.Nil || len(img.Transform) == 0 || img.Transform[0] != '{' ||
			json.Unmarshal(img.Transform, &flags) != nil || (img.Kind != "main" && img.Kind != "detail" && img.Kind != "sku") {
			return nil, false
		}
		chosen := r.ChartCover != nil && img.Asset == *r.ChartCover
		if flags.Chart || chosen {
			if img.Kind != "detail" {
				return nil, false
			}
			chartFound = chartFound || chosen
			out = append(out, img)
			continue
		}
		if _, exists := pool[img.Asset]; exists {
			return nil, false
		}
		pool[img.Asset] = img
		// 原样素材允许保留原用途，不作为跨用途贴图候选。
		fixed[img.Asset] = flags.Original && len(flags.Placements) == 0
	}
	if !chartFound {
		return nil, false
	}
	appendGroup := func(ids []uuid.UUID, kind string) bool {
		seen := map[uuid.UUID]bool{}
		for _, id := range ids {
			img, ok := pool[id]
			if !ok || seen[id] || fixed[id] && img.Kind != kind {
				return false
			}
			seen[id] = true
			img.Kind = kind
			out = append(out, img)
		}
		return true
	}
	if !appendGroup(l.Main, "main") || !appendGroup(l.Detail, "detail") {
		return nil, false
	}
	for color, id := range r.SKUCovers {
		if color == "" || pool[id].Color != color || !appendGroup([]uuid.UUID{id}, "sku") {
			return nil, false
		}
	}
	return out, true
}

package db

import (
	"regexp"
	"slices"
	"strings"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

var salesRefPattern = regexp.MustCompile("^[a-f0-9]{64}$")

// 富文本只允许工作台的段落和图位。样板中的图片地址不能进入新稿。
type ShopDetailBlock struct {
	Kind string          `json:"kind"`
	ID   string          `json:"id,omitempty"`
	Runs []ShopDetailRun `json:"runs"`
}
type ShopDetailRun struct {
	Text      string `json:"text"`
	Bold      bool   `json:"bold,omitempty"`
	Italic    bool   `json:"italic,omitempty"`
	Underline bool   `json:"underline,omitempty"`
}

func (p ShopProduct) validDetail() bool {
	if len(p.Layout) == 0 {
		return !p.OmitImages
	}
	var lines []string
	seen := map[string]bool{}
	images := 0
	for _, b := range p.Layout {
		switch b.Kind {
		case "p", "ol", "ul":
			if b.ID != "" {
				return false
			}
			var line strings.Builder
			for _, r := range b.Runs {
				line.WriteString(r.Text)
			}
			lines = append(lines, line.String())
			continue
		case "chart", "template":
			if b.ID != "" || (b.Kind == "template" && p.OmitImages) {
				return false
			}
			if b.Kind == "chart" {
				images++
			}
		case "asset":
			if id, e := uuid.Parse(b.ID); e != nil || id == uuid.Nil || id.String() != b.ID {
				return false
			}
			images++
		default:
			return false
		}
		key := b.Kind + b.ID
		if len(b.Runs) != 0 || seen[key] {
			return false
		}
		seen[key] = true
	}
	return images <= 30 && strings.TrimSpace(strings.Join(lines, "\n")) == strings.TrimSpace(p.Description)
}

// 从已保存的方案版本生成独立描述，核对桌面端携带的素材和印花编号。
func (p ShopProduct) draftDetail(d Draft) (map[string]interface{}, error) {
	blocks := slices.Clone(p.Layout)
	assets := []uuid.UUID{}
	fill := func(text string) string { return strings.ReplaceAll(text, "{print_code}", d.Code) }
	for i, b := range blocks {
		if b.Kind == "asset" {
			assets = append(assets, uuid.MustParse(b.ID))
		}
		if b.Kind == "chart" && (d.SizeChart == nil || d.SizeChart.Asset == nil) {
			return nil, pgx.ErrNoRows
		}
		blocks[i].Runs = slices.Clone(b.Runs)
		for j, r := range b.Runs {
			blocks[i].Runs[j].Text = fill(r.Text)
		}
	}
	if d.ProductDetail == nil || !slices.Equal(assets, d.ProductDetail.AssetIDs) || d.Description != fill(p.Description) {
		return nil, pgx.ErrNoRows
	}
	detail := map[string]interface{}{"description": d.Description, "layout": blocks, "asset_ids": assets}
	if p.OmitImages {
		detail["omit_template_images"] = true
	}
	return detail, nil
}

package httpapi

import (
	"html"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"
	"tapams/server/internal/db"
	"tapams/server/internal/identity"
	m "tapams/server/internal/miaoshou"
)

type detailRun struct {
	Text                    string
	Bold, Italic, Underline bool
}
type detailBlock struct {
	Kind     string
	ID       uuid.UUID
	Runs     []detailRun
	pictures []uuid.UUID
}

func (p singlePlan) pictureSource(id uuid.UUID) uuid.UUID {
	if copyID, ok := p.publishCopies[id]; ok {
		if id == p.chart {
			return copyID
		}
		for _, detail := range p.detail {
			if id == detail {
				return copyID
			}
		}
	}
	return id
}

// 调用方先验证完整排列，再按原始下标取图。
func permutePictures(ids []uuid.UUID, order []int) []uuid.UUID {
	if len(order) == 0 {
		return ids
	}
	result := make([]uuid.UUID, len(order))
	for i, j := range order {
		result[i] = ids[j]
	}
	return result
}

func (p *singlePlan) orderInserts(order []int) bool {
	if len(order) == 0 {
		return true
	}
	var assets []uuid.UUID
	for _, b := range p.layout {
		if b.Kind == "asset" {
			assets = append(assets, b.ID)
		}
	}
	if !db.ValidOrder(order, len(assets)) {
		return false
	}
	p.layout = append([]detailBlock(nil), p.layout...)
	next := 0
	for i, b := range p.layout {
		if b.Kind == "asset" {
			p.layout[i].ID = assets[order[next]]
			next++
		}
	}
	return true
}

// 在转存前将模板图位展开；公共图片只允许引用本款快照里的素材。
func (p *singlePlan) arrangeDetail(materials map[uuid.UUID]bool) error {
	templates := p.detail
	// 旧方案全选改写正文后可能只剩段落。保留已有位置，否则在末尾补齐本稿详情图。
	expected := len(templates)
	hasTemplate := false
	for _, b := range p.layout {
		switch b.Kind {
		case "template":
			hasTemplate = true
		case "asset", "chart":
			expected++
		}
	}
	if !hasTemplate && len(templates) > 0 {
		p.layout = append(p.layout, detailBlock{Kind: "template"})
	}
	p.detail = nil
	seen := map[string]bool{}
	for i := range p.layout {
		b := &p.layout[i]
		key := b.Kind
		switch b.Kind {
		case "p", "ul", "ol":
			continue
		case "template":
			b.pictures = templates
		case "chart":
			b.pictures = []uuid.UUID{p.chart}
		case "asset":
			if !materials[b.ID] {
				return identity.ErrInput
			}
			b.pictures = []uuid.UUID{b.ID}
			key = b.ID.String()
		default:
			return identity.ErrInput
		}
		if seen[key] || len(b.pictures) == 0 || b.pictures[0] == uuid.Nil {
			return identity.ErrInput
		}
		seen[key] = true
		p.detail = append(p.detail, b.pictures...)
		if len(p.detail) > 30 {
			return identity.ErrInput
		}
	}
	if len(p.detail) != expected {
		return identity.ErrInput
	}
	_, err := p.richNotes(nil)
	return err
}

// 不接收任意 HTML。仅使用已校验的图片空间回执和固定格式标签。
func (p singlePlan) richNotes(images map[uuid.UUID]m.PictureReceipt) (string, error) {
	var lines []string
	for _, b := range p.layout {
		if len(b.pictures) != 0 {
			continue
		}
		var line strings.Builder
		for _, r := range b.Runs {
			line.WriteString(r.Text)
		}
		lines = append(lines, line.String())
	}
	custom := strings.TrimSpace(strings.Join(lines, "\n")) != strings.TrimSpace(p.description)
	var out strings.Builder
	group := ""
	closeGroup := func() {
		if group != "" {
			out.WriteString("</" + group + ">")
			group = ""
		}
	}
	inserted := false
	replace := func() {
		if inserted {
			return
		}
		for _, line := range strings.Split(strings.ReplaceAll(p.description, "\r\n", "\n"), "\n") {
			out.WriteString("<p>" + html.EscapeString(line) + "</p>")
		}
		inserted = true
	}
	for _, b := range p.layout {
		if len(b.pictures) > 0 {
			closeGroup()
			for _, id := range b.pictures {
				path := "asset:" + id.String()
				if images != nil {
					if images[id].ID <= 0 || images[id].Path == "" {
						return "", identity.ErrInput
					}
					path = images[id].Path
				}
				out.WriteString(`<img src="` + html.EscapeString(path) + `">`)
			}
			continue
		}
		if custom {
			replace()
			continue
		}
		tag := "p"
		if b.Kind != group {
			closeGroup()
		}
		if b.Kind == "ul" || b.Kind == "ol" {
			tag = "li"
			if group == "" {
				group = b.Kind
				out.WriteString("<" + group + ">")
			}
		}
		out.WriteString("<" + tag + ">")
		for _, r := range b.Runs {
			text := html.EscapeString(r.Text)
			if r.Underline {
				text = "<u>" + text + "</u>"
			}
			if r.Italic {
				text = "<em>" + text + "</em>"
			}
			if r.Bold {
				text = "<strong>" + text + "</strong>"
			}
			out.WriteString(text)
		}
		out.WriteString("</" + tag + ">")
	}
	closeGroup()
	if custom && !inserted {
		replace()
	}
	if utf8.RuneCountInString(out.String()) > 10000 {
		return "", identity.ErrInput
	}
	return out.String(), nil
}

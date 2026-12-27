package httpapi

import (
	"github.com/google/uuid"
	"strings"
	m "tapams/server/internal/miaoshou"
	"testing"
)

func TestDetailLayout(t *testing.T) {
	a, b := uuid.New(), uuid.New()
	p := singlePlan{detail: []uuid.UUID{b}, description: "介绍 <b>\n洗护", layout: []detailBlock{
		{Kind: "p", Runs: []detailRun{{Text: "介绍 <b>", Bold: true}}},
		{Kind: "asset", ID: a}, {Kind: "template"}, {Kind: "ol", Runs: []detailRun{{Text: "洗护"}}},
	}}
	if e := p.arrangeDetail(map[uuid.UUID]bool{a: true}); e != nil {
		t.Fatal(e)
	}
	images := map[uuid.UUID]m.PictureReceipt{a: {ID: 1, Path: "https://images.example/a"}, b: {ID: 2, Path: "https://images.example/b"}}
	s, e := p.richNotes(images)
	if e != nil || s != `<p><strong>介绍 &lt;b&gt;</strong></p><img src="https://images.example/a"><img src="https://images.example/b"><ol><li>洗护</li></ol>` {
		t.Fatal(s, e)
	}
	p.description = "本稿"
	if s, e = p.richNotes(images); e != nil || !strings.HasPrefix(s, "<p>本稿</p>") || strings.Contains(s, "洗护") {
		t.Fatal(s, e)
	}
	p.description = strings.Repeat("ก", 10000)
	if _, e = p.richNotes(images); e == nil {
		t.Fatal("未限制总长度")
	}
	for _, row := range []detailBlock{{Kind: "script"}, {Kind: "asset", ID: b}, {Kind: "chart"}, {Kind: "template"}} {
		q := singlePlan{layout: []detailBlock{row}}
		if q.arrangeDetail(nil) == nil {
			t.Fatal("非法图文", row.Kind)
		}
	}
}

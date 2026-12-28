package httpapi

import (
	"strings"
	"testing"

	"github.com/google/uuid"

	"tapams/server/internal/creative"
	"tapams/server/internal/db"
)

func TestRegionDetection(t *testing.T) {
	a := extractionAnalysis{Layout: "front_back", Panels: []analysisPanel{{Surface: "front", Confidence: 0.95, Box: []int{0, 0, 900, 800}}, {Surface: "back", Confidence: 0.96, Box: []int{0, 0, 900, 800}}}}
	for i, part := range db.PrintParts {
		if !strings.Contains(extractionAnalysisPrompt, part) {
			t.Fatal(part)
		}
		a.Prints = append(a.Prints, detectedPrint{Part: part, Side: db.PartSide(part), State: "确定", Box: []int{i * 80, 10, i*80 + 50, 100}})
	}
	valid, skipped := checkedPrints(a)
	if len(valid) != 10 || len(skipped) != 0 {
		t.Fatal(valid, skipped)
	}
	a.Prints[1].State = "疑似"
	a.Prints[2].Box = []int{30, 50, 300, 1001}
	a.Prints[3].Part = "左下摆"
	poster := a.Prints[1]
	poster.State = "确定"
	poster.Box = []int{910, 10, 970, 100}
	a.Prints = append(a.Prints, a.Prints[0], poster)
	valid, skipped = checkedPrints(a)
	if len(valid) != 7 || len(skipped) != 5 {
		t.Fatal("可疑和重复区域应单独跳过")
	}
	batch := uuid.New()
	var panels []creative.ExtractionPanel
	for _, p := range valid {
		panels = append(panels, creative.ExtractionPanel{Side: p.Side, Asset: uuid.New(), Region: &db.PrintRegion{Part: p.Part}})
	}
	for i, s := range buildExtractionStepInputs(db.CreativeInput{}, panels, batch) {
		if s.PairGroupID == nil || *s.PairGroupID != batch || len(s.Faces) != 1 || s.Faces[0].Region.Part != valid[i].Part {
			t.Fatal("多部位抠图步骤错误")
		}
	}
}

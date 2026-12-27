package creative

import (
	"encoding/json"
	"github.com/google/uuid"
	"tapams/server/internal/db"
	"testing"
)

func TestCreative(t *testing.T) {
	s := Settings{Key: uuid.New(), Mode: "variation", Model: "gpt-image-2", Count: 5, Width: 1024, Height: 1024, Versions: []uuid.UUID{uuid.New()}, Transparent: true}
	for _, n := range []int{1, 4, 5, 10, 11} {
		s.Count = n
		if s.valid() != (n >= 5 && n <= 10) {
			t.Fatal(n)
		}
	}
	s.Count = 1
	s.Mode = "trial"
	if !s.valid() || complete("pair", []db.CreativeFace{{Side: "front"}}) {
		t.Fatal("试生或配对异常")
	}
	s.Mode = "free"
	s.Versions = nil
	s.Prompt = "真实服装印花"
	if !s.valid() {
		t.Fatal("真实模型参数不应被拒绝")
	}
	s.Model = "not-configured"
	if s.valid() {
		t.Fatal("未配置模型不应运行")
	}
}

func TestMergePairedVariationInputs(t *testing.T) {
	group := uuid.New()
	inputs := []db.CreativeInput{
		{Mode: "front", Label: "印花裂变", PairGroupID: &group, Faces: []db.CreativeFace{{Side: "front", Asset: uuid.New()}}},
		{Mode: "back", Label: "印花裂变", PairGroupID: &group, Faces: []db.CreativeFace{{Side: "back", Asset: uuid.New()}}},
		{Mode: "front", Label: "独立印花", Faces: []db.CreativeFace{{Side: "front", Asset: uuid.New(), Quality: json.RawMessage(`{"batch_id":"` + uuid.NewString() + `"}`)}}},
	}
	merged := mergePairedVariationInputs(inputs)
	if len(merged) != 2 {
		t.Fatalf("合并后输入数量=%d, want 2", len(merged))
	}
	if merged[0].Mode != "pair" || len(merged[0].Faces) != 2 || merged[0].Faces[0].Side != "front" || merged[0].Faces[1].Side != "back" {
		t.Fatalf("正反面未合并为 pair: %+v", merged[0])
	}
}

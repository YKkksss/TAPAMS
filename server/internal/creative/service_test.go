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

func TestBindPairedVariationGroups(t *testing.T) {
	group := uuid.New()
	inputs := []db.CreativeInput{
		{Mode: "front", Label: "印花裂变", Faces: []db.CreativeFace{{Side: "front", Asset: uuid.New(), Quality: json.RawMessage(`{"pair_group_id":"` + group.String() + `"}`)}}},
		{Mode: "back", Label: "印花裂变", Faces: []db.CreativeFace{{Side: "back", Asset: uuid.New(), Quality: json.RawMessage(`{"pair_group_id":"` + group.String() + `"}`)}}},
		{Mode: "front", Label: "独立印花", Faces: []db.CreativeFace{{Side: "front", Asset: uuid.New(), Quality: json.RawMessage(`{"batch_id":"` + uuid.NewString() + `"}`)}}},
	}
	bound := bindPairedVariationGroups(inputs)
	if len(bound) != 3 {
		t.Fatalf("绑定后输入数量=%d, want 3", len(bound))
	}
	if bound[0].PairGroupID == nil || bound[1].PairGroupID == nil || *bound[0].PairGroupID != group || *bound[1].PairGroupID != group {
		t.Fatalf("正反面未绑定同一关联组: %+v", bound)
	}
	if bound[2].PairGroupID != nil {
		t.Fatalf("独立印花不应被绑定: %+v", bound[2])
	}
}

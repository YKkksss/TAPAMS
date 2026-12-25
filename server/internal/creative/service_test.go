package creative

import (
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

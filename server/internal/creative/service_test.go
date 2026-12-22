package creative

import (
	"context"
	"github.com/google/uuid"
	"image"
	"tapams/server/internal/db"
	"testing"
)

func TestCreative(t *testing.T) {
	s := Settings{Key: uuid.New(), Mode: "variation", Model: "simulation", Count: 5, Width: 1024, Height: 1024, Versions: []uuid.UUID{uuid.New()}, Transparent: true}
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
	s.Prompt = "模拟"
	imgs, err := (Simulation{}).Render(context.Background(), s, db.CreativeInput{Slot: 1}, nil)
	if err != nil || len(imgs) != 1 || imgs[0].Bounds() != image.Rect(0, 0, 1024, 1024) {
		t.Fatal("生成异常")
	}
	if _, _, _, a := imgs[0].At(0, 0).RGBA(); a != 0 {
		t.Fatal("背景不透明")
	}
	s.Model = "not-configured"
	if s.valid() {
		t.Fatal("未配置模型不应运行")
	}
}

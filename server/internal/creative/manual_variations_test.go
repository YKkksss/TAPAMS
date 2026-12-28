package creative

import (
	"testing"

	"github.com/google/uuid"
)

func TestManualVariationSettings(t *testing.T) {
	parent := uuid.New()
	versions := []uuid.UUID{uuid.New(), uuid.New()}
	for _, count := range []int{0, 4, 5, 10, 11} {
		s := manualVariationSettings(parent, versions, count)
		if s.valid() != (count >= 5 && count <= 10) || s.Key != parent || s.Mode != "variation" || s.Count != count || !s.Transparent || len(s.Versions) != 2 || s.Versions[1] != versions[1] {
			t.Fatalf("裂变数量或正背引用错误: %d", count)
		}
	}
	if manualVariationSettings(parent, nil, 5).valid() {
		t.Fatal("没有抠图结果时不能创建裂变")
	}
}

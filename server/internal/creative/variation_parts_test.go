package creative

import (
	"github.com/google/uuid"
	"tapams/server/internal/db"
	"testing"
)

func TestGroupedVariationsKeepSlots(t *testing.T) {
	group := uuid.New()
	in := []db.CreativeInput{}
	for _, part := range []string{"前胸大图", "前下摆", "左袖", "右袖"} {
		in = append(in, db.CreativeInput{Mode: "front", Faces: []db.CreativeFace{{Side: "front", Region: &db.PrintRegion{Part: part, Group: &group}}}})
	}
	bound := bindPairedVariationGroups(in)
	slots := variationSlots(bound, 5, true)
	if len(slots) != 20 {
		t.Fatal(len(slots))
	}
	ids := map[uuid.UUID]bool{}
	for i, r := range slots {
		if r.PairGroupID == nil || *r.PairGroupID == group || *r.PairGroupID != *slots[i%5].PairGroupID || r.VariantNo != i%5+1 || r.Faces[0].Region.Part != in[i/5].Faces[0].Region.Part {
			t.Fatalf("组次或部位错误 %v", r)
		}
		ids[*r.PairGroupID] = true
	}
	if len(ids) != 5 || ids[*variationSlots(bound, 5, true)[0].PairGroupID] {
		t.Fatal("跨组或跨批串组")
	}
	isolated := []db.CreativeInput{{Mode: "front", Faces: []db.CreativeFace{{Side: "front", Region: &db.PrintRegion{Part: "左袖"}, Quality: []byte(`{"pair_group_id":"` + group.String() + `"}`)}}}, in[1]}
	isolated[1].PairGroupID = nil
	if bindPairedVariationGroups(isolated)[0].PairGroupID != nil {
		t.Fatal("解除关联后不应再次绑定")
	}
}

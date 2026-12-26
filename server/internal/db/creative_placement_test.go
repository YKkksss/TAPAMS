package db

import (
	"encoding/json"
	"testing"
)

func TestClonePlacementSnapshotIsIndependent(t *testing.T) {
	original := json.RawMessage(`{"placement_binding_id":"old","source_id":"source","coordinate_space":"image_normalized","normalized_quad":[{"x":0.2,"y":0.3},{"x":0.6,"y":0.3},{"x":0.6,"y":0.8},{"x":0.2,"y":0.8}]}`)
	cloned := clonePlacementSnapshot(original)
	var value map[string]interface{}
	if err := json.Unmarshal(cloned, &value); err != nil {
		t.Fatal(err)
	}
	if value["placement_binding_id"] == "old" || value["source_id"] != nil {
		t.Fatalf("快照仍保留原关联标识: %s", cloned)
	}
	if value["placement_mode"] != "inherited_snapshot" {
		t.Fatalf("未标记为独立继承快照: %s", cloned)
	}
	if string(original) == string(cloned) {
		t.Fatal("定位快照没有复制")
	}
}

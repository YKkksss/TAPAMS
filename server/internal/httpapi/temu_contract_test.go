package httpapi

import (
	"encoding/json"
	"testing"
)

func TestTemuItemViewJSONUsesDesktopContract(t *testing.T) {
	value, err := json.Marshal(temuItemView{
		ID:           "item-id",
		SourceItemID: "source-id",
		Title:        "测试商品",
		ImageURLs:    []string{"https://img.example/item.jpg"},
		Created:      true,
	})
	if err != nil {
		t.Fatal(err)
	}
	var payload map[string]any
	if err := json.Unmarshal(value, &payload); err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"id", "source_item_id", "title", "image_urls", "created"} {
		if _, ok := payload[key]; !ok {
			t.Fatalf("缺少桌面端约定字段 %q: %s", key, value)
		}
	}
	for _, key := range []string{"ID", "SourceItemID", "ImageURLs"} {
		if _, ok := payload[key]; ok {
			t.Fatalf("不应输出 Go 字段名 %q: %s", key, value)
		}
	}
}

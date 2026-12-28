package db

import (
	"encoding/json"
	"testing"
)

func TestPictureOrderSnapshot(t *testing.T) {
	snapshot := []byte(`{"style":{"attributes":{"product_detail":{"layout":[{"kind":"asset"},{"kind":"chart"},{"kind":"asset"}]}}}}`)
	d := Draft{Colors: []string{"red", "white"}, Images: []DraftImage{
		{Kind: "detail", Transform: json.RawMessage("{}")},
		{Kind: "detail", Transform: json.RawMessage(`{"size_chart":true}`)},
		{Kind: "detail", Transform: json.RawMessage("{}")},
	}}
	ok := []int{1, 0}
	if !(PictureOrder{SKU: ok, Inserts: ok, Detail: ok}).valid(d, snapshot) {
		t.Fatal("合法排列被拒绝")
	}
	for _, bad := range [][]int{{-1, 0}, {2, 0}, {0}, {0, 0}, {0, 1, 2}} {
		if (PictureOrder{SKU: bad}).valid(d, snapshot) || (PictureOrder{Inserts: bad}).valid(d, snapshot) || (PictureOrder{Detail: bad}).valid(d, snapshot) {
			t.Fatal("非法排列被接受", bad)
		}
	}
}

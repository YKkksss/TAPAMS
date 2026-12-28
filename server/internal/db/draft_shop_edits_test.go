package db

import (
	"encoding/json"
	"testing"
)

func TestDraftShopEdits(t *testing.T) {
	var revision DraftRevision
	if err := json.Unmarshal([]byte(`{"shop_edits":{"720":{"stock":0,"cod":false,"attributes":{},"overrides":{"sku":{"stock":0}}}}}`), &revision); err != nil {
		t.Fatal(err)
	}
	edits := revision.ShopEdits
	link := &ShopLink{Targets: []string{"720", "730"}}
	skus := map[string]bool{"sku": true}
	if !edits.validFor(link, skus) || edits.validFor(nil, skus) || edits.validFor(link, nil) || edits.validFor(&ShopLink{Targets: []string{"720:another"}}, skus) {
		t.Fatal("店铺方案或规格范围校验错误")
	}
	p := ShopProduct{Shop: "720", Stock: 10, COD: true, Attributes: map[string][]string{"1": {"2"}}}
	after := edits[p.Shop].Apply(p)
	if after.Stock != 0 || after.COD || len(after.Attributes) != 0 || p.Stock != 10 || len(p.Attributes) != 1 {
		t.Fatal("必须支持零库存、取消货到付款和清空属性，不得改写店铺方案")
	}
	for _, invalid := range []DraftShopEdit{{Brand: "foreign"}, {Weight: -1}, {Title: "x"}, {Overrides: map[string]DraftOverride{"sku": {PriceTHB: "-1"}}}} {
		edits["720"] = invalid
		if edits.validFor(link, skus) {
			t.Fatal("未拦截无效调整")
		}
	}
}

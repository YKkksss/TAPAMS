package db

import (
	"encoding/json"
	"testing"

	"github.com/google/uuid"
)

func TestSharedDefaults(t *testing.T) {
	a := ShopProduct{Shop: "11", Warehouse: "111", Brand: "0", Name: "测试", Template: uuid.New(), CID: "123", Description: "测试", Colors: []string{"white", "red"}, Sizes: []string{"100"}, Price: "18", Cost: "15", PriceTHB: "119", Weight: 200, Length: 30, Width: 20, Height: 3}
	b := a
	b.Shop, b.Scheme, b.Colors = "12", uuid.NewString(), []string{"red", "white"}
	c := ShopCatalog{Revision: 3, Shops: []ShopProduct{a, b}}
	d := Draft{Template: a.Template, Colors: a.Colors, ShopProduct: &ShopLink{Shop: a.Shop, Revision: 3, Group: uuid.New(), Targets: []string{a.Shop, b.SchemeKey()}}}
	raw := json.RawMessage(`{"style":{"logistics":{"priceTHB":"88"}}}`)
	out, _, err := c.snapshot(raw, d)
	var result struct {
		Default string `json:"delivery_price_thb"`
	}
	if err != nil || json.Unmarshal(out, &result) != nil || result.Default != "88" {
		t.Fatal("读取商品价格失败", err)
	}
	for _, keys := range [][]string{{"11", "11"}, {"11", "12"}, {b.SchemeKey(), "11"}, {"11", "13"}} {
		d.ShopProduct.Targets = keys
		if _, _, err = c.snapshot(raw, d); err == nil {
			t.Fatal("未拒绝无效的投递目标")
		}
	}
}

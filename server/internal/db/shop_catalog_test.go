package db

import (
	"encoding/json"
	"github.com/google/uuid"
	"testing"
)

func TestShopCatalogLegacyTitle(t *testing.T) {
	plan := ShopProduct{Shop: uuid.NewString(), Name: "短袖", Title: "旧模板", Description: "通用描述", Template: uuid.New(), CID: "1196560", Colors: []string{"red"}, Sizes: []string{"100"}, Price: "17.28", Cost: "13.8", Stock: 50, Weight: 300, Length: 36, Width: 28, Height: 2}
	p := plan
	p.Shop, p.Plan, p.Warehouse, p.Brand = "100", plan.Shop, "999", "0"
	p.Title, p.Description = "历史标题", "独立描述"
	p.Inherit = []string{"title", "text"}
	c := ShopCatalog{Shops: []ShopProduct{p}, Templates: []ShopProduct{plan}}
	if !c.resolve() || c.Shops[0].Title != p.Title || c.Shops[0].Description != plan.Description {
		t.Fatal("旧配置只能继承描述，不能覆盖标题")
	}
	c.Templates[0].Description = ""
	if c.resolve() {
		t.Fatal("缺少商品描述仍应拒绝保存")
	}
}

func TestShopCatalogSnapshot(t *testing.T) {
	template := uuid.New()
	plan := ShopProduct{Shop: uuid.NewString(), Name: "短袖", Description: "คำอธิบาย", Template: template, CID: "1196560", Colors: []string{"red"}, Sizes: []string{"100"}, Price: "17.28", Cost: "13.8", Stock: 50, Weight: 300, Length: 36, Width: 28, Height: 2}
	p := plan
	p.Shop = "100"
	p.Stock = 2
	plan.PriceTHB = "88"
	p.CID = "1201296"
	p.Plan = plan.Shop
	p.Inherit = []string{"pricing"}
	p.Warehouse = "7709922888999999911"
	p.Brand = "0"
	c := ShopCatalog{Revision: 1, Shops: []ShopProduct{p}, Templates: []ShopProduct{plan}}
	if !c.resolve() || c.Shops[0].Stock != 50 || c.Shops[0].CID != p.CID {
		t.Fatal("字段继承范围错误")
	}
	d := Draft{ShopProduct: &ShopLink{Shop: p.Shop, Group: uuid.New(), Revision: 1}, Template: template, Colors: p.Colors}
	base := json.RawMessage(`{"style":{"logistics":{"priceTHB":"85","originPriceTHB":"77"},"attributes":{"miaoshou_metadata":{"shop_ids":["200"]},"fabric":"棉"}}}`)
	raw, sizes, err := c.snapshot(base, d)
	var out struct {
		Style struct {
			Logistics  map[string]interface{}
			Attributes struct {
				Fabric  string
				Pending struct {
					Shops      []string `json:"shop_ids"`
					Warehouses map[string]string
					CID        string
				} `json:"pending_tk"`
				Old json.RawMessage `json:"miaoshou_metadata"`
			}
		}
	}
	if err != nil || json.Unmarshal(raw, &out) != nil || len(sizes) != 1 {
		t.Fatal("缺少快照")
	}
	if out.Style.Logistics["priceTHB"] != "88" || out.Style.Logistics["originPriceTHB"] != "77" {
		t.Fatal("应优先使用方案售价，参考货源价沿用商品资料")
	}
	c.Shops[0].PriceTHB = ""
	raw, _, err = c.snapshot(base, d)
	if err != nil || json.Unmarshal(raw, &out) != nil || out.Style.Logistics["priceTHB"] != "85" {
		t.Fatal("未定泰铢价的旧方案应继承商品资料")
	}
	if ValidTHB("0") || ValidTHB("88.555") || !ValidTHB("88.50") {
		t.Fatal("泰铢精度校验异常")
	}
	a := out.Style.Attributes
	if a.Fabric != "棉" || a.Old != nil || a.Pending.CID != p.CID || len(a.Pending.Shops) != 1 || a.Pending.Shops[0] != p.Shop || a.Pending.Warehouses[p.Shop] != p.Warehouse {
		t.Fatal("店铺或类目串用")
	}
	d.ShopProduct.Shop = "200"
	if _, _, err := c.snapshot(base, d); err == nil {
		t.Fatal("允许跨店")
	}
	d.ShopProduct.Shop = p.Shop
	d.ShopProduct.Revision = 2
	if _, _, err := c.snapshot(base, d); err == nil {
		t.Fatal("忽略指定版本")
	}
	c.Shops[0].Inherit = []string{"warehouse"}
	if c.resolve() {
		t.Fatal("允许继承仓库")
	}
	c.Shops[0].Inherit = nil
	c.Shops = append(c.Shops, p)
	if c.resolve() {
		t.Fatal("重复店铺")
	}
}

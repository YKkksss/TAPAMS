package db

import (
	"encoding/json"
	"github.com/google/uuid"
	"testing"
)

func TestShopCatalogSnapshot(t *testing.T) {
	template := uuid.New()
	plan := ShopProduct{Shop: uuid.NewString(), Name: "短袖", Title: "เสื้อ", Description: "คำอธิบาย", Template: template, CID: "1196560", Colors: []string{"red"}, Sizes: []string{"100"}, Price: "17.28", Cost: "13.8", Stock: 50, Weight: 300, Length: 36, Width: 28, Height: 2}
	p := plan
	p.Shop = "100"
	p.Stock = 2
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
	base := json.RawMessage(`{"style":{"attributes":{"miaoshou_metadata":{"shop_ids":["200"]},"fabric":"棉"}}}`)
	raw, sizes, err := c.snapshot(base, d)
	var out struct {
		Style struct {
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

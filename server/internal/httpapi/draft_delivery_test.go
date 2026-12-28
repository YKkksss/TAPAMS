package httpapi

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/google/uuid"
	"tapams/server/internal/db"
)

func TestSharedDelivery(t *testing.T) {
	var d singleDraft
	err := json.Unmarshal([]byte(`{"id":"00000000-0000-4000-8000-000000000001","revision":2,
 "title_th":"เสื้อยืดแขนสั้นสำหรับเด็กผู้ชาย","description_th":"ข้อมูลสินค้า",
 "base":{"style_code":"X1","delivery_price_thb":"88","style":{"category_id":"123","currency":"CNY","price":17.28,"logistics":{"priceTHB":"111"}}},
 "images":[{"asset_id":"00000000-0000-4000-8000-000000000002","kind":"main","transform":{}},
 {"asset_id":"00000000-0000-4000-8000-000000000003","kind":"sku","color_code":"darkblue","transform":{}},
 {"asset_id":"00000000-0000-4000-8000-000000000004","kind":"detail","transform":{}}],
 "skus":[{"sku":"X1+darkblue+100+@222","color_code":"darkblue","size_code":"100"}]}`), &d)
	if err != nil {
		t.Fatal(err)
	}
	d.Template = uuid.New()
	d.Overrides = map[string]db.DraftOverride{"X1+darkblue+100+@222": {PriceTHB: "199"}}
	cat := tkSnapshot{At: time.Now(), Data: json.RawMessage(`{"categoryMetadata":{"categoryProductAttrList":[{"attrId":"1","name":"A","isMandatory":true,"values":[{"id":"2","name":"B"}]}]}}`)}
	p := db.ShopProduct{Template: d.Template, CID: "123", Colors: []string{"darkblue"}, Sizes: []string{"100"}, Attributes: map[string][]string{"1": {"2"}}, Price: "17.28", Cost: "15", Length: 20, Width: 30, Height: 2, Weight: 250}
	if !deliveryFits(d, p) {
		t.Fatal("同类目同图同规格应匹配")
	}
	for i, v := range []struct {
		shop            int64
		id, code, price string
		want            float64
	}{{7, "7", "aa", "", 88}, {8, "8", "bb", "99", 99}} {
		p.Shop, p.PriceTHB, p.Warehouse, p.Stock = v.id, v.price, v.id+"9", 10+i
		sales, e := readShopSales(sampleShirt(v.shop, v.code), v.shop, "X1")
		if e != nil {
			t.Fatal(e)
		}
		raw, e := assembleDelivery(p, sales, cat, cat, []string{"7", "8"})
		if e != nil {
			t.Fatal(e)
		}
		copy := d
		applyDelivery(&copy, p)
		plan, e := buildSinglePlan(copy, raw, db.DraftTarget{Draft: d.ID, Revision: 2}, v.shop)
		if e != nil {
			t.Fatal(e)
		}
		row := plan.item.SKUMap[";s;"+v.code+";"]
		if row.Price != v.want || row.Stock != 10+i || row.ShopIDToWarehouseIDAndStockMap[v.id][p.Warehouse] == "" || len(plan.item.CollectBoxDetailShopList) != 1 || plan.item.Title != d.Title || plan.description != d.Description || plan.main[0] != d.Images[0].Asset {
			t.Fatalf("第 %d 家店发生串用", i+1)
		}
		if _, e = buildSinglePlan(copy, raw, db.DraftTarget{Draft: d.ID, Revision: 2}, 100); e == nil {
			t.Fatal("跨店误用样板")
		}
	}
	if d.Base.Style.Logistics.PriceTHB != "111" || len(d.Overrides) != 1 {
		t.Fatal("修改了来源稿")
	}
	for _, defaultID := range []uuid.UUID{uuid.New(), uuid.Nil} {
		p.Template = defaultID
		if !deliveryFits(d, p) {
			t.Fatal("店铺默认套图不应限制已生成的合规稿件")
		}
	}
	for _, change := range []func(*db.ShopProduct){
		func(p *db.ShopProduct) { p.CID = "321" },
		func(p *db.ShopProduct) { p.Sizes = []string{"110"} },
		func(p *db.ShopProduct) { p.Colors = []string{"red"} },
		func(p *db.ShopProduct) { p.Chart = uuid.NewString() },
	} {
		bad := p
		change(&bad)
		if deliveryFits(d, bad) {
			t.Fatal("不兼容的目标应禁用")
		}
	}
	p.Attributes["1"] = []string{"999"}
	if _, err = assembleDelivery(p, shopSales{}, cat, cat, []string{"7"}); err == nil {
		t.Fatal("失效的属性值不能投递")
	}
}

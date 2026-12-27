package httpapi

import (
	"context"
	"encoding/json"
	"tapams/server/internal/db"
	m "tapams/server/internal/miaoshou"
	"testing"
)

func sampleShirt(shop int64, id string) m.CollectBoxItemDetail {
	return m.CollectBoxItemDetail{ShopID: shop, Site: "TH", CID: "123", SKUPropertyList: []m.CollectBoxSKUProperty{
		{AttrID: "100007", AttrName: "ขนาด", AttrValueList: []m.CollectBoxSKUValue{{AttrValueID: "s", AttrValue: "100 (เด็ก)"}}},
		{AttrID: "100000", AttrName: "สี", AttrValueList: []m.CollectBoxSKUValue{{AttrValueID: id, AttrValue: "dark blue"}, {AttrValueID: "p", AttrValue: "white (plain) "}}},
	}, SKUMap: map[string]m.CollectBoxSKU{";s;" + id + ";": {ItemNum: "X1-dark blue-100+@111"}, ";p;s;": {ItemNum: "X1-white-100"}}}
}

func TestShopSalesImport(t *testing.T) {
	x := sampleShirt(7, "c")
	p, e := readShopSales(x, 7, "X1")
	if e != nil || len(p.Keys) != 1 || p.Keys[0] != ";s;c;" || p.Colors["darkblue"].Name != "สีน้ำเงินเข้ม" || len(p.Colors) != 1 {
		t.Fatal(p, e)
	}
	if _, e = readShopSales(x, 8, "X1"); e == nil {
		t.Fatal("跨店")
	}
	if _, e = readShopSales(x, 7, "X"); e == nil {
		t.Fatal("款号前缀误匹配")
	}
	x.SKUMap[";c;s;"] = m.CollectBoxSKU{ItemNum: "X1-dark blue-100"}
	if _, e = readShopSales(x, 7, "X1"); e == nil {
		t.Fatal("组合键有歧义")
	}
}

func TestShopSalesDraft(t *testing.T) {
	var d singleDraft
	if json.Unmarshal([]byte(`{"id":"00000000-0000-4000-8000-000000000001","revision":1,"title_th":"เสื้อยืดสำหรับเด็กสีสวยงาม","description_th":"ใหม่",
 "base":{"style_code":"X1","style":{"currency":"THB","weight_g":300,"price":88,"logistics":{"originPrice":"10","originCurrency":"CNY"}}},
 "images":[{"asset_id":"00000000-0000-4000-8000-000000000002","kind":"main","transform":{}},{"asset_id":"00000000-0000-4000-8000-000000000003","kind":"sku","color_code":"darkblue","transform":{}}],
 "skus":[{"sku":"X1+darkblue+100+@222","color_code":"darkblue","size_code":"100"}]}`), &d) != nil {
		t.Fatal("稿件")
	}
	p, _ := readShopSales(sampleShirt(7, "a"), 7, "X1")
	q, _ := readShopSales(sampleShirt(8, "b"), 8, "X1")
	target := db.DraftTarget{Draft: d.ID, Revision: 1}
	var a storedListing
	if json.Unmarshal([]byte(`{"miaoshou":{"cid":"123","packageLength":1,"packageWidth":1,"packageHeight":1,"productAttributes":[{"attributeId":"1","attributeName":"A","attributeValues":[{"valueId":"2","valueName":"B"}]}],"collectBoxDetailShopList":[{"shopId":7,"site":"TH"},{"shopId":8,"site":"TH"}]},"miaoshou_metadata":{"sales_mapping_source":"miaoshou_category","stock":8,"warehouses":{"7":"77","8":"88"}}}`), &a) != nil {
		t.Fatal("配置")
	}
	a.Meta.Profiles = map[string]shopSales{"7": p, "8": q}
	raw, _ := json.Marshal(a)
	plan, e := buildSinglePlan(d, raw, target, 8)
	row := plan.item.SKUMap[";s;b;"]
	if e != nil || len(plan.item.CollectBoxDetailShopList) != 1 || row.ItemNum != "X1+darkblue+100+@222" || row.ShopIDToWarehouseIDAndStockMap["8"]["88"] != "8" {
		t.Fatal("目标店配置串用", e)
	}
	d.Base.StyleCode = "X2"
	if _, e = buildSinglePlan(d, raw, target, 7); e == nil {
		t.Fatal("跨款")
	}
	d.Base.StyleCode = "X1"
	a.Meta.Profiles["7"] = q
	raw, _ = json.Marshal(a)
	if _, e = buildSinglePlan(d, raw, target, 7); e == nil {
		t.Fatal("冒用另一店的规格")
	}
}

func TestShopSalesIsolationAndReceipt(t *testing.T) {
	ctx := context.Background()
	cache := memoryTK{}
	client := m.Client{}
	key := salesKey("org", client, 7, 123, "X1")
	item := sampleShirt(7, "c")
	p, _ := readShopSales(item, 7, "X1")
	cache[key], _ = json.Marshal(p)
	profiles := map[string]shopSales{"7": p}
	if !currentShopSales(ctx, cache, "org", client, "7", "123", profiles) || currentShopSales(ctx, cache, "other", client, "7", "123", profiles) || currentShopSales(ctx, cache, "org", client, "7", "124", profiles) {
		t.Fatal("隔离")
	}
	q := tkQuery{kind: "category-metadata", cid: 123, shops: []int64{7, 8}}
	snap := tkSnapshot{Data: json.RawMessage(`{"categoryMetadata":{}}`)}
	if e := attachShopSales(ctx, cache, "org", client, q, "X1", &snap); e != nil {
		t.Fatal(e)
	}
	var doc struct {
		ShopSales       map[string]shopSales
		ShopSalesStatus map[string]string
	}
	if json.Unmarshal(snap.Data, &doc) != nil || len(doc.ShopSales) != 1 || doc.ShopSalesStatus["7"] != "matched" {
		t.Fatal("只读状态错误")
	}
	delete(item.SKUMap, ";p;s;")
	item.SKUPropertyList[1].AttrValueList = item.SKUPropertyList[1].AttrValueList[:1]
	if checkSaleReceipt(ctx, cache, "org", client, p, item, item, context.DeadlineExceeded) || cache[p.statusKey(key)] != nil {
		t.Fatal("网络错误改变匹配状态")
	}
	if !checkSaleReceipt(ctx, cache, "org", client, p, item, item, nil) || string(cache[p.statusKey(key)]) != "verified" {
		t.Fatal("未记录回读")
	}
	wrong := sampleShirt(7, "z")
	if checkSaleReceipt(ctx, cache, "org", client, p, item, wrong, nil) || currentShopSales(ctx, cache, "org", client, "7", "123", profiles) {
		t.Fatal("回读差异未拦截")
	}
}

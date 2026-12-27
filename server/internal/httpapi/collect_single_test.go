package httpapi

import (
	"encoding/json"
	"github.com/google/uuid"
	"tapams/server/internal/db"
	m "tapams/server/internal/miaoshou"
	"testing"
)

func TestPilotPlan(t *testing.T) {
	const draft = `{
 "id":"00000000-0000-4000-8000-000000000001","revision":2,
 "title_th":"เสื้อยืดแขนสั้นสำหรับเด็กผู้ชาย","description_th":"ตัวอย่าง",
 "base":{"style":{"currency":"THB","weight_g":300,"price":88.0000,"logistics":{"originPrice":"17.28","originCurrency":"CNY"}}},
 "images":[{"asset_id":"00000000-0000-4000-8000-000000000002","kind":"main","transform":{}},
 {"asset_id":"00000000-0000-4000-8000-000000000003","kind":"sku","color_code":"BK","transform":{}},
 {"asset_id":"00000000-0000-4000-8000-000000000004","kind":"detail","transform":{}}],
 "skus":[{"sku":"DS+BK+100+@1","color_code":"BK","size_code":"100"}]}`
	cfg := json.RawMessage(`{"miaoshou":{"cid":"1201296","packageLength":36,"packageWidth":28,"packageHeight":2,
 "productAttributes":[{"attributeId":"1","attributeName":"A","attributeValues":[{"valueId":"2","valueName":"B"}]}],
 "skuPropertyList":[{"attrId":"100000","attrName":"Color","attrValueList":[{"attrValueId":"abc","attrValue":"black"}]},
 {"attrId":"100007","attrName":"Size","attrValueList":[{"attrValueId":"def","attrValue":"100"}]}],
 "collectBoxDetailShopList":[{"shopId":20027987,"site":"TH"}]},
 "miaoshou_metadata":{"sample_shop":"20027987","sample_cid":"1201296","sample_keys":[";def;abc;"],"stock":0,"warehouses":{"20027987":"9876543210123456789"},
 "choices":{"color":{"values":{"BK":"abc"}},"size":{"values":{"100":"def"}}}}}`)
	var d singleDraft
	if e := json.Unmarshal([]byte(draft), &d); e != nil {
		t.Fatal(e)
	}
	target := db.DraftTarget{Draft: d.ID, Revision: 2}
	p, e := buildSinglePlan(d, cfg, target, 20027987)
	if e != nil {
		t.Fatal(e)
	}
	row := p.item.SKUMap[";def;abc;"]
	if row.Price != 88 || row.OriginPrice != 17.28 || row.PriceIncludeVAT != 88 || row.Weight != 0.3 || row.ShopIDToWarehouseIDAndStockMap["20027987"]["9876543210123456789"] != "0" {
		t.Fatal(row)
	}
	imgs := map[uuid.UUID]m.PictureReceipt{}
	for i, id := range p.pictures() {
		imgs[id] = m.PictureReceipt{ID: int64(i + 1), Width: 1000, Height: 1000, Path: "https://images.example/item.jpg"}
	}
	if e = p.materialize(imgs); e != nil || len(p.item.ImgURLs) != 1 || p.item.Notes == "" {
		t.Fatal("图文组装失败", e)
	}
	stock := 1
	for _, input := range []db.DraftTarget{{Draft: d.ID, Revision: 1}, {Draft: d.ID, Revision: 2, Stock: &stock}, {Draft: d.ID, Revision: 2, Price: "8.123"}} {
		if _, err := buildSinglePlan(d, cfg, input, 20027987); err == nil {
			t.Fatal("不应放行", input)
		}
	}
	if _, err := buildSinglePlan(d, cfg, target, 1); err == nil {
		t.Fatal("非授权店")
	}
	d.ProductDetail = &db.DraftProductDetail{AssetIDs: []uuid.UUID{uuid.New()}}
	if _, err := buildSinglePlan(d, cfg, target, 20027987); err == nil {
		t.Fatal("不能上传稿件外的图片")
	}
}

package httpapi

import (
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"tapams/server/internal/db"
	m "tapams/server/internal/miaoshou"
)

func TestRevisionSKUPrices(t *testing.T) {
	rows := make(map[string]json.RawMessage)
	for i := 0; i < 70; i++ {
		rows[fmt.Sprintf("SKU-%d", i)] = json.RawMessage(`{"origin_price":"17.28","price":"17.28","stock":100}`)
	}
	decode := func() (db.DraftRevision, error) {
		body, err := json.Marshal(map[string]map[string]json.RawMessage{"overrides": rows})
		if err != nil {
			t.Fatal(err)
		}
		c, _ := gin.CreateTestContext(httptest.NewRecorder())
		c.Request = httptest.NewRequest("POST", "/api/v1/publication-drafts/revisions", strings.NewReader(string(body)))
		c.Request.Header.Set("Content-Type", "application/json")
		var edit db.DraftRevision
		err = decodeLimitedJSON(c, &edit, 256<<10)
		return edit, err
	}
	edit, err := decode()
	if err != nil || len(edit.Overrides) != 70 {
		t.Fatal("批量修订解析失败", err)
	}
	for sku, row := range edit.Overrides {
		if row.OriginPrice != "17.28" || row.Price != "17.28" || row.Stock == nil || *row.Stock != 100 {
			t.Fatal("价格或库存丢失", sku)
		}
	}
	rows["SKU-0"] = json.RawMessage(`{"originPrice":"17.28"}`)
	if _, err := decode(); err == nil {
		t.Fatal("不应接受未知字段")
	}
}

func TestBuildSinglePlan(t *testing.T) {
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
 "miaoshou_metadata":{"sales_mapping_source":"miaoshou_category","sample_shop":"20027987","sample_cid":"1201296","sample_keys":[";def;abc;"],"stock":0,"warehouses":{"20027987":"9876543210123456789"},
 "choices":{"color":{"values":{"BK":"abc"}},"size":{"values":{"100":"def"}}}}}`)
	var d singleDraft
	if e := json.Unmarshal([]byte(draft), &d); e != nil {
		t.Fatal(e)
	}
	target := db.DraftTarget{Draft: d.ID, Revision: 2}
	t.Run("纯文字旧排版自动补齐十张详情图并排除尺码表", func(t *testing.T) {
		edit := d
		edit.Images = append([]db.DraftImage(nil), d.Images...)
		for i := 1; i < 10; i++ {
			edit.Images = append(edit.Images, db.DraftImage{Kind: "detail", Asset: uuid.New(), Transform: json.RawMessage("{}")})
		}
		chart := uuid.New()
		edit.Images = append(edit.Images, db.DraftImage{Kind: "detail", Asset: chart, Transform: json.RawMessage(`{"size_chart":true}`)})
		detail := &edit.Base.Style.Attributes.Detail
		for i := 0; i < 7; i++ {
			detail.Layout = append(detail.Layout, detailBlock{Kind: "p"})
		}
		plan, err := buildSinglePlan(edit, cfg, target, 20027987)
		if err != nil || len(plan.detail) != 10 || plan.chart != chart {
			t.Fatal("详情图数量异常", err)
		}
		imgs := map[uuid.UUID]m.PictureReceipt{}
		for i, id := range plan.pictures() {
			imgs[id] = m.PictureReceipt{ID: int64(i + 1), Width: 1000, Height: 1000, Path: "https://images.example/" + id.String()}
		}
		if err := plan.materialize(imgs); err != nil || strings.Count(plan.item.Notes, "<img ") != 10 || strings.Contains(plan.item.Notes, chart.String()) || !strings.HasPrefix(plan.item.Notes, "<p>"+edit.Description+"</p>") {
			t.Fatal("正文或插图异常", err)
		}
		for _, image := range edit.Images[2:12] {
			if strings.Count(plan.item.Notes, image.Asset.String()) != 1 {
				t.Fatal("详情图丢失或重复")
			}
		}
		detail.OmitImages = true
		off, err := buildSinglePlan(edit, cfg, target, 20027987)
		if err != nil || len(off.detail) != 0 || off.chart != chart {
			t.Fatal("未遵守手动关闭设置", err)
		}
		detail.OmitImages = false
		onlyChart := edit
		onlyChart.Images = append(edit.Images[:2:2], edit.Images[12])
		if _, err := buildSinglePlan(onlyChart, cfg, target, 20027987); err == nil {
			t.Fatal("尺码图不能替代商品详情图")
		}
		for i := 10; i <= 30; i++ {
			edit.Images = append(edit.Images, db.DraftImage{Kind: "detail", Asset: uuid.New(), Transform: json.RawMessage("{}")})
		}
		if _, err := buildSinglePlan(edit, cfg, target, 20027987); err == nil {
			t.Fatal("自动补齐后不得超过 30 张")
		}
	})
	t.Run("逐稿调整图片不改主图和颜色映射", func(t *testing.T) {
		edit := d
		edit.Colors = []string{"BK", "WH"}
		edit.Order = &db.PictureOrder{SKU: []int{1, 0}, Detail: []int{1, 0}, Inserts: []int{1, 0}}
		white, extra, a, b := uuid.New(), uuid.New(), uuid.New(), uuid.New()
		edit.Images = append(edit.Images, db.DraftImage{Kind: "sku", Color: "WH", Asset: white, Transform: json.RawMessage("{}")},
			db.DraftImage{Kind: "detail", Asset: extra, Transform: json.RawMessage("{}")})
		next := edit.Rows[0]
		next.Color, next.SKU = "WH", "DS+WH+100+@1"
		edit.Rows = append(edit.Rows, next)
		attrs := fmt.Sprintf(`{"product_materials":[{"asset_id":"%s"},{"asset_id":"%s"}],"product_detail":{"layout":[{"kind":"asset","id":"%s"},{"kind":"p"},{"kind":"template"},{"kind":"asset","id":"%s"}]}}`, a, b, a, b)
		if err := json.Unmarshal([]byte(attrs), &edit.Base.Style.Attributes); err != nil {
			t.Fatal(err)
		}
		config := strings.NewReplacer(`"BK":"abc"`, `"BK":"abc","WH":"xyz"`, `";def;abc;"`, `";def;abc;",";def;xyz;"`,
			`"attrValue":"black"}`, `"attrValue":"black"},{"attrValueId":"xyz","attrValue":"white"}`).Replace(string(cfg))
		plan, err := buildSinglePlan(edit, json.RawMessage(config), target, 20027987)
		if err != nil || len(plan.main) != 1 || plan.main[0] != d.Images[0].Asset || len(plan.detail) != 4 ||
			plan.detail[0] != b || plan.detail[1] != extra || plan.detail[2] != d.Images[2].Asset || plan.detail[3] != a ||
			plan.layout[1].Kind != "p" || plan.item.SKUMap[";def;xyz;"].ItemNum != next.SKU {
			t.Fatal("图文顺序或 SKU 组合异常", err)
		}
		axis := plan.item.SKUPropertyList[0].AttrValueList
		if len(axis) != 2 || axis[0].AttrValueID != "xyz" || axis[0].ImgURL != white.String() || axis[1].ImgURL != d.Images[1].Asset.String() {
			t.Fatal("选色图与规格未同步移动")
		}
		edit.Order.SKU = []int{0, 0}
		if _, err := buildSinglePlan(edit, json.RawMessage(config), target, 20027987); err == nil {
			t.Fatal("不可重复引用颜色")
		}
	})
	t.Run("默认尺码图按本稿素材类型认定", func(t *testing.T) {
		id := uuid.New()
		for _, tc := range []struct {
			kind, processing string
			ok               bool
		}{
			{"size", "pending", true}, {"size", "", true}, {"size", "original", true},
			{"detail", "original", true}, {"detail", "pending", false}, {"model", "print", false},
		} {
			edit := d
			edit.SizeChart = &db.DraftSizeChart{Asset: &id}
			data, err := json.Marshal(map[string][]map[string]string{"product_materials": {
				{"asset_id": id.String(), "kind": tc.kind, "processing": tc.processing},
			}})
			if err != nil || json.Unmarshal(data, &edit.Base.Style.Attributes) != nil {
				t.Fatal("构造商品快照失败")
			}
			plan, err := buildSinglePlan(edit, cfg, target, 20027987)
			if (err == nil) != tc.ok {
				t.Fatalf("尺码图来源判断错误 %v: %v", tc, err)
			}
			if tc.ok {
				imgs := map[uuid.UUID]m.PictureReceipt{}
				for i, asset := range plan.pictures() {
					imgs[asset] = m.PictureReceipt{ID: int64(i + 1), Width: 1000, Height: 1000, Path: "https://images.example/" + asset.String() + ".jpg"}
				}
				if plan.chart != id || plan.materialize(imgs) != nil || plan.item.SizeChartType != "image" || plan.item.SizeChart != imgs[id].Path {
					t.Fatal("未带入本稿尺码表")
				}
			}
			foreign := uuid.New()
			edit.SizeChart.Asset = &foreign
			if _, err := buildSinglePlan(edit, cfg, target, 20027987); err == nil {
				t.Fatal("不能使用其他商品的尺码图")
			}
			if tc.kind == "size" && tc.processing == "pending" {
				edit.SizeChart = nil
				edit.ProductDetail = &db.DraftProductDetail{AssetIDs: []uuid.UUID{id}}
				if _, err := buildSinglePlan(edit, cfg, target, 20027987); err == nil {
					t.Fatal("尺码图兼容规则不能放宽普通详情图校验")
				}
			}
		}
	})
	t.Run("选图修订只组装所选成品", func(t *testing.T) {
		edit := d
		edit.Images = append([]db.DraftImage(nil), d.Images...)
		for i := range edit.Images {
			edit.Images[i].Slot = uuid.New()
		}
		edit.Images[0].Color = "BK"
		main, sku := edit.Images[0].Asset, edit.Images[1].Asset
		edit.Cover = sku
		edit.Layout = &db.PictureLayout{Main: []uuid.UUID{sku}, Detail: []uuid.UUID{main, sku}}
		edit.SKUImages = map[string]uuid.UUID{"BK": main}
		plan, err := buildSinglePlan(edit, cfg, target, 20027987)
		if err != nil || len(plan.main) != 1 || plan.main[0] != sku || len(plan.detail) != 2 || plan.detail[0] != main || plan.detail[1] != sku || plan.sku["BK"] != main {
			t.Fatal("主图、详情或选色图未按修订组装", err)
		}
		for _, invalid := range [][]uuid.UUID{{main, main}, {uuid.New()}} {
			edit.Layout.Detail = invalid
			if _, err := buildSinglePlan(edit, cfg, target, 20027987); err == nil {
				t.Fatal("误用重复图或稿外图")
			}
		}
		edit.Layout.Detail = []uuid.UUID{main}
		edit.Images[0].Color = "WH"
		if _, err := buildSinglePlan(edit, cfg, target, 20027987); err == nil {
			t.Fatal("选色图不能跨色")
		}
		edit.SKUImages = nil
		if _, err := buildSinglePlan(edit, cfg, target, 20027987); err == nil {
			t.Fatal("清空选色图不应回填默认值")
		}
	})
	p, e := buildSinglePlan(d, cfg, target, 20027987)
	if e != nil {
		t.Fatal(e)
	}
	row := p.item.SKUMap[";def;abc;"]
	if row.Price != 88 || row.OriginPrice != 17.28 || row.PriceIncludeVAT != 88 || row.Weight != 0.3 || row.ShopIDToWarehouseIDAndStockMap["20027987"]["9876543210123456789"] != "0" {
		t.Fatal(row)
	}
	override := d
	override.Overrides = map[string]db.DraftOverride{row.ItemNum: {OriginPrice: "19.50"}}
	custom, err := buildSinglePlan(override, cfg, target, 20027987)
	if err != nil || custom.item.SKUMap[";def;abc;"].OriginPrice != 19.50 || custom.item.SKUMap[";def;abc;"].Price != 88 {
		t.Fatal("SKU 货源价应独立于税前售价", err)
	}
	imgs := map[uuid.UUID]m.PictureReceipt{}
	for i, id := range p.pictures() {
		imgs[id] = m.PictureReceipt{ID: int64(i + 1), Width: 1000, Height: 1000, Path: "https://images.example/item.jpg"}
	}
	if e = p.materialize(imgs); e != nil || len(p.item.ImgURLs) != 1 || p.item.Notes == "" {
		t.Fatal("图文组装失败", e)
	}
	for _, input := range []db.DraftTarget{{Draft: d.ID, Revision: 1}, {Draft: d.ID, Revision: 2, Price: "8.12345"}} {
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

func TestThaiPrice(t *testing.T) {
	for _, tc := range []struct {
		price, currency, rate string
		want                  float64
	}{
		{"1.005", "CNY", "5", 5.03}, {"88", "THB", "", 88},
		{"88", "THB", "5", 0}, {"17", "CNY", "0", 0}, {"17", "CNY", "1e2", 0},
		{"0.0001", "CNY", "5", 0}, {"12", "USD", "", 0},
	} {
		got, err := thaiPrice(tc.price, tc.currency, tc.rate)
		if got != tc.want || (err != nil) != (tc.want == 0) {
			t.Errorf("换算 %v 得到 %v, %v", tc, got, err)
		}
	}
}

func TestBuildSinglePlanAllowsOtherStoreAndNonZeroStock(t *testing.T) {
	const draft = `{
 "id":"00000000-0000-4000-8000-000000000011","revision":1,
 "title_th":"เสื้อยืดแขนสั้นสำหรับเด็กผู้ชาย","description_th":"ตัวอย่าง",
 "base":{"style":{"currency":"USD","weight_g":300,"price":88.0000,"logistics":{"originPrice":"17.28","originCurrency":"EUR"}}},
 "images":[{"asset_id":"00000000-0000-4000-8000-000000000012","kind":"main","transform":{}},
 {"asset_id":"00000000-0000-4000-8000-000000000013","kind":"sku","color_code":"BK","transform":{}},
 {"asset_id":"00000000-0000-4000-8000-000000000014","kind":"detail","transform":{}}],
 "skus":[{"sku":"DS+BK+100+@1","color_code":"BK","size_code":"100"}]}`
	cfg := json.RawMessage(`{"miaoshou":{"cid":"9988","packageLength":36,"packageWidth":28,"packageHeight":2,
 "productAttributes":[{"attributeId":"1","attributeName":"A","attributeValues":[{"valueId":"2","valueName":"B"}]}],
 "skuPropertyList":[{"attrId":"color-attr","attrName":"Color","attrValueList":[{"attrValueId":"color-value","attrValue":"black"}]},
 {"attrId":"size-attr","attrName":"Size","attrValueList":[{"attrValueId":"size-value","attrValue":"100"}] }],
 "collectBoxDetailShopList":[{"shopId":9001,"site":"TH"}]},
 "miaoshou_metadata":{"sales_mapping_source":"miaoshou_category","stock":3,"warehouses":{"9001":"warehouse-1"},
 "choices":{"color":{"values":{"BK":"color-value"}},"size":{"values":{"100":"size-value"}}}}}`)
	var d singleDraft
	if err := json.Unmarshal([]byte(draft), &d); err != nil {
		t.Fatal(err)
	}
	target := db.DraftTarget{Draft: d.ID, Revision: 1}
	if _, err := buildSinglePlan(d, cfg, target, 9001); err != errListingMoney {
		t.Fatal("不应把其他币种直接当成人民币或泰铢")
	}
	d.Base.Style.Logistics.OriginCurrency = "CNY"
	d.Base.Style.Currency = "CNY"
	if _, err := buildSinglePlan(d, cfg, target, 9001); err != errListingMoney {
		t.Fatal("未核对汇率时不能提交")
	}
	d.Base.Style.Logistics.PriceTHB = "88"
	for _, tc := range []struct {
		sku, shop, rate string
		want            float64
	}{
		{"", "", "", 88}, {"89.50", "", "", 89.50}, {"89", "90", "", 90},
		{"0", "", "", 0}, {"", "88.001", "", 0}, {"", "", "5.1", 0},
	} {
		for _, sku := range d.Rows {
			if d.Overrides == nil {
				d.Overrides = map[string]db.DraftOverride{}
			}
			d.Overrides[sku.SKU] = db.DraftOverride{PriceTHB: tc.sku}
		}
		target.PriceTHB, target.Rate = tc.shop, tc.rate
		got, err := buildSinglePlan(d, cfg, target, 9001)
		if tc.want == 0 {
			if err != errListingMoney {
				t.Fatal("非法或冲突的泰铢价未被拒绝")
			}
			continue
		}
		row := got.item.SKUMap[";size-value;color-value;"]
		if err != nil || row.Price != tc.want || row.PriceIncludeVAT != tc.want || row.OriginPrice != 17.28 {
			t.Fatalf("泰铢售价或人民币货源价错误 %v %v", tc, err)
		}
	}
	d.Base.Style.Logistics.PriceTHB, target.PriceTHB = "", ""
	target.Price, target.Rate = "17.28", "5.099"
	p, err := buildSinglePlan(d, cfg, target, 9001)
	if err != nil {
		t.Fatal(err)
	}
	row := p.item.SKUMap[";size-value;color-value;"]
	if row.Price != 88.11 || row.PriceIncludeVAT != 88.11 || row.OriginPrice != 17.28 {
		t.Fatal("本店售价应只折算一次，货源价格不变")
	}
	if row.Stock != 3 || row.ShopIDToWarehouseIDAndStockMap["9001"]["warehouse-1"] != "3" {
		t.Fatalf("店铺或库存未沿用: %#v", row)
	}
	if strings.Contains(p.item.Title, "END.Kids") {
		t.Fatal("不应依赖试点店铺")
	}
}

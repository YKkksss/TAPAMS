package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	m "tapams/server/internal/miaoshou"
)

func TestWarehouseAvailable(t *testing.T) {
	data := json.RawMessage(`{"shopWarehouseList":[{"shopId":12,"warehouseList":[{"warehouseId":"9","warehouseEffectStatus":"1"},{"warehouseId":10,"warehouseEffectStatus":0},{"shopId":"15","warehouseId":11,"warehouseEffectStatus":1}]}]}`)
	if !warehouseAvailable(data, "12", "9") || warehouseAvailable(data, "15", "9") || warehouseAvailable(data, "12", "10") || warehouseAvailable(data, "12", "11") {
		t.Fatal("仓库归属或启用状态校验错误")
	}
}

func TestProductSelections(t *testing.T) {
	raw := json.RawMessage(`{"categoryMetadata":{"categoryProductAttrList":[
	 {"attrId":"11","isMandatory":"1","values":[{"id":"17","name":"A"}],"valueIdAndRequiredAttrIdsMap":{"17":["12"]}},
	 {"attrId":"12","isMultipleSelected":true,"values":[{"id":"18","name":"B"},{"id":"19","name":"C"}]},
	 {"attrId":"13","requiredRegions":["US"],"values":[{"id":"17","name":"A"}]}]}}`)
	a := m.CollectBoxProductAttribute{AttributeID: "11", AttributeNameAlias: "材质", AttributeValues: []m.CollectBoxAttributeValue{{ValueID: "17", ValueName: "A"}}}
	b := m.CollectBoxProductAttribute{AttributeID: "12", AttributeNameAlias: "材质", AttributeValues: []m.CollectBoxAttributeValue{{ValueID: "18", ValueName: "B"}, {ValueID: "19", ValueName: "C"}}}
	valid := func(values ...m.CollectBoxProductAttribute) bool { return productSelectionsValid(raw, values) }
	if !valid(b, a) || valid(a) || valid(b) || valid(b, a, a) {
		t.Fatal("关联必填或重复属性检查错误")
	}
	for _, id := range []string{"", "17", "19", "旧选项"} {
		b.AttributeValues[0].ValueID = id
		if valid(a, b) {
			t.Fatal("空编号、同名跨字段、重复或旧选项不应通过")
		}
	}
}

func TestCreateOnlyAndReadBack(t *testing.T) {
	for _, change := range []string{"", "属性", "主图", "选色图", "详情"} {
		changed := change != ""
		item := m.CollectBoxItemDetail{ShopID: 12, Site: "TH", CID: "32", Title: strings.Repeat("ก", 26), Weight: 0.3, PackageWidth: 28, PackageLength: 36, PackageHeight: 2,
			Notes: "ทดสอบ", ImgURLs: []string{"https://example.org/a.jpg"}, CollectBoxDetailShopList: []m.CollectBoxDetailShop{{ShopID: 12, Site: "TH"}},
			ProductAttributes: []m.CollectBoxProductAttribute{{AttributeID: "11", AttributeValues: []m.CollectBoxAttributeValue{{ValueID: "1"}}}},
			SKUPropertyList:   []m.CollectBoxSKUProperty{{AttrID: "1", AttrValueList: []m.CollectBoxSKUValue{{AttrValueID: "2", ImgURL: "https://example.org/red.jpg"}}}},
			SKUMap:            map[string]m.CollectBoxSKU{";2;3;": {Price: 88}}}
		calls := 0
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			calls++
			switch {
			case calls == 1 && strings.HasSuffix(r.URL.Path, "/create_collect_box_item"):
				_, _ = w.Write([]byte(`{"result":"success","code":"0","data":{"detailId":"5"}}`))
			case calls == 2 && strings.HasSuffix(r.URL.Path, "/get_shop_collect_item_info"):
				got := item
				got.DetailID = 5
				switch change {
				case "主图":
					got.ImgURLs = []string{"https://example.org/b.jpg"}
				case "选色图":
					got.SKUPropertyList = nil
				case "详情":
					got.Notes = "อื่น"
				case "属性":
					got.ProductAttributes = nil
				}
				_ = json.NewEncoder(w).Encode(map[string]interface{}{"result": "success", "code": "0", "data": map[string]interface{}{"claimToShopIds": []int{12}, "shopCollectItemInfo": got}})
			default:
				t.Error("禁止发布、重试或其他额外请求")
				w.WriteHeader(400)
			}
		}))
		client := m.Client{AppKey: "test", AppSecret: "dummy", BaseURL: srv.URL}
		id, ok, err := createAndVerifyBox(context.Background(), nil, "", client, singlePlan{item: item})
		srv.Close()
		if calls != 2 || id != 5 || ok == changed || (err != nil) != changed {
			t.Fatal("回执核验错误", calls, id, ok, err)
		}
	}
}

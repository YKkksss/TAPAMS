package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"tapams/server/internal/db"
	"tapams/server/internal/miaoshou"
	"testing"
	"time"
)

type listingCache map[string][]byte

func (c listingCache) load(_ context.Context, k string) ([]byte, error) { return c[k], nil }
func (c listingCache) save(context.Context, string, []byte, time.Duration) error {
	panic("预检禁止写入")
}
func TestListingSnapshotScope(t *testing.T) {
	now := time.Now().UTC()
	client := miaoshou.Client{}
	raw, _ := json.Marshal(map[string]interface{}{"miaoshou": json.RawMessage(`{"cid":"5","productAttributes":[{"attributeId":"3","attributeValues":[{"valueId":"4","valueName":"A"}]}]}`), "miaoshou_metadata": map[string]interface{}{"warehouses": map[string]string{"1": "8"}, "shop_ids": []string{"1"}, "cid": "5", "dictionary_times": []time.Time{now, now}}})
	cache := listingCache{}
	for _, q := range []tkQuery{{kind: "warehouses", site: "TH", shops: []int64{1}}, {kind: "category-metadata", site: "TH", cid: 5, shops: []int64{1}}} {
		cache[q.key("org", client)], _ = json.Marshal(tkSnapshot{At: now, Data: json.RawMessage(`{"shopWarehouseList":[{"shopId":1,"warehouseList":[{"warehouseId":"8","warehouseEffectStatus":"1"}]}],"categoryMetadata":{"categoryProductAttrList":[{"attrId":"3","values":[{"id":"4","name":"A"}]}]}}`)})
	}
	test := func(org, shop string) bool {
		_, issue := newListingCheck(org, client, cache, listingShops()).validate(context.Background(), shop, raw)
		return issue == nil
	}
	if !test("org", "1") || test("other", "1") || test("org", "2") {
		t.Fatal("字典未按店铺与组织隔离")
	}
	for k := range cache {
		delete(cache, k)
		break
	}
	if test("org", "1") {
		t.Fatal("缺失规则不能通过")
	}
}

func listingShops() []db.ShopRow {
	return []db.ShopRow{{ExternalShopID: "1", Provider: "miaoshou", Platform: "tiktok", Site: "TH", AuthState: "active", PublishEnabled: true}}
}

func TestListingAutomaticRefresh(t *testing.T) {
	ctx := context.Background()
	const raw = `{"miaoshou":{"cid":"5","productAttributes":[{"attributeId":"3","attributeNameAlias":"材质","attributeValues":[{"valueId":"4","valueName":"A"}]}],"collectBoxDetailShopList":[{"shopId":1,"site":"TH","brandId":"0"}]},"miaoshou_metadata":{"shop_ids":["1"],"cid":"5","warehouses":{"1":"8"},"fetched_at":"2020-01-01T00:00:00Z","dictionary_times":["2020-01-01T00:00:00Z","2020-01-01T00:00:01Z"]}}`
	const attrs = `{"attrId":"3","attributeNameAlias":"材质","values":[{"id":"4","name":"A"}]}`
	const cat = `{"categoryMetadata":{"categoryProductAttrList":[` + attrs + `,{"attrId":"7","attributeNameAlias":"年龄","isMandatory":false}]}}`
	const wh = `{"shopWarehouseList":[{"shopId":1,"warehouseList":[{"warehouseId":"8","warehouseEffectStatus":"1"}]}]}`
	for _, tc := range []struct{ name, category, warehouse, code, msg string }{
		{"仅时间变化及新增可选属性", cat, wh, "", ""},
		{"属性必填", strings.Replace(cat, "false", "true", 1), wh, "ATTRIBUTE_INVALID", "年龄"},
		{"已选值变更", strings.Replace(cat, `"A"`, `"B"`, 1), wh, "ATTRIBUTE_INVALID", "材质"},
		{"仓库失效", cat, strings.Replace(wh, `"8"`, `"9"`, 1), "WAREHOUSE_INVALID", "仓库"},
		{"不可沿用过期数据", "", wh, "RULES_UNAVAILABLE", "类目"},
		{"新增尺码图要求", strings.Replace(cat, `"categoryProductAttrList"`, `"categoryConfig":{"sizeChartIsRequired":1},"categoryProductAttrList"`, 1), wh, "CHART_REQUIRED", "尺码图"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var calls atomic.Int32
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls.Add(1)
				var data string
				switch {
				case strings.HasSuffix(r.URL.Path, "/get_category_metadata"):
					data = tc.category
				case strings.HasSuffix(r.URL.Path, "/get_shop_warehouse_list"):
					data = tc.warehouse
				default:
					t.Errorf("不应调用 %s", r.URL.Path)
				}
				if data == "" {
					w.WriteHeader(503)
					return
				}
				w.Write([]byte(`{"result":"success","data":` + data + `}`))
			}))
			defer srv.Close()
			client := miaoshou.Client{HTTP: srv.Client(), BaseURL: srv.URL, AppKey: "test", AppSecret: "test"}
			cache := memoryTK{}
			q := tkQuery{kind: "category-metadata", site: "TH", cid: 5, shops: []int64{1}}
			cache[q.key("org", client)], _ = json.Marshal(tkSnapshot{At: time.Now().Add(-16 * time.Minute), Data: json.RawMessage(cat)})
			input := json.RawMessage(raw)
			rules := newListingCheck("org", client, cache, listingShops())
			for i := 0; i < 2; i++ {
				issue := rules.validatePlan(ctx, "1", input, singlePlan{})
				if tc.code == "" && issue != nil || tc.code != "" && (issue == nil || issue.Code != tc.code || !strings.Contains(issue.Message, tc.msg)) {
					t.Fatalf("核验结果不符: %+v", issue)
				}
			}
			want := int32(2)
			if tc.category == "" {
				want = 1
			}
			if tc.code == "" {
				// 新请求再次核验时命中新快照，稿内时间戳仍为原值。
				if issue := newListingCheck("org", client, cache, listingShops()).validatePlan(ctx, "1", input, singlePlan{}); issue != nil {
					t.Fatal(issue)
				}
			}
			if string(input) != raw || calls.Load() != want {
				t.Fatal("原稿被改写或重复请求", calls.Load())
			}
			_, issue := newListingCheck("org", client, cache, nil).validate(ctx, "1", input)
			if issue == nil || issue.Code != "SHOP_UNAVAILABLE" || calls.Load() != want {
				t.Fatal("无授权不得读取字典")
			}
		})
	}
}

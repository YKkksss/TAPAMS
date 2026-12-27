package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"github.com/redis/go-redis/v9"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"tapams/server/internal/db"
	"tapams/server/internal/miaoshou"
	"testing"
	"time"
)

type memoryTK map[string][]byte

func (m memoryTK) load(_ context.Context, key string) ([]byte, error) {
	if v, ok := m[key]; ok {
		return v, nil
	}
	return nil, redis.Nil
}
func (m memoryTK) save(_ context.Context, key string, value []byte, _ time.Duration) error {
	if m == nil {
		return errors.New("写入失败")
	}
	m[key] = value
	return nil
}
func TestTKResolve(t *testing.T) {
	for _, tc := range []struct{ kind, query, path, field, body string }{
		{"category-tree", "site=TH", "get_category_tree_by_site", `"cateTree":{"1":{"cid":1}}`, `{"site":"TH"}`},
		{"category-metadata", "site=TH&cid=1", "get_category_metadata", `"categoryMetadata":{"categorySaleAttrList":[]}`, `{"cid":1,"site":"TH"}`},
		{"category-metadata", "site=TH&cid=1&shop_ids=2,1,2", "get_category_metadata", `"categoryMetadata":{"categorySaleAttrList":[]}`, `{"cid":1,"shopIds":[1,2],"site":"TH"}`},
		{"brands", "shop_id=1&brand_name=ABC&next_page_token=x", "get_brand_list", `"brandList":[]`, `{"brandName":"ABC","nextPageToken":"x","shopId":1}`},
		{"warehouses", "shop_ids=1", "get_shop_warehouse_list", `"shopWarehouseList":[]`, `{"shopIds":[1]}`},
		{"manufacturers", "shop_id=1", "get_manufacturer_list", `"manufacturerList":[]`, `{"refresh":0,"shopId":1}`},
		{"responsible-persons", "shop_id=1", "get_responsible_person_list", `"responsiblePersonList":[]`, `{"refresh":0,"shopId":1}`},
		{"price-templates", "", "get_price_template_list", `"priceTemplateList":[]`, `{"pageNo":1,"pageSize":20,"site":"TH"}`},
		{"site-defaults", "", "get_site_default_setting", `"siteAndBuyerLogisticDefaultChargeMap":{"TH":0}`, `{}`},
	} {
		t.Run(tc.kind, func(t *testing.T) {
			status := 200
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if status != 200 {
					w.WriteHeader(status)
					return
				}
				var body json.RawMessage
				if json.NewDecoder(r.Body).Decode(&body) != nil || r.Method != "POST" || !strings.HasSuffix(r.URL.Path, "/"+tc.path) || r.Header.Get("x-sign") == "" || string(body) != tc.body {
					t.Errorf("请求不符合官方定义: %s %s", r.URL.Path, body)
				}
				w.Write([]byte(`{"result":"success","data":{` + tc.field + `}}`))
			}))
			defer srv.Close()
			c := miaoshou.Client{HTTP: srv.Client(), BaseURL: srv.URL, AppKey: "test", AppSecret: "test"}
			args, _ := url.ParseQuery(tc.query)
			q, e := parseTKQuery(tc.kind, args)
			if e != nil {
				t.Fatal(e)
			}
			m := memoryTK{}
			ctx := context.Background()
			if _, err := q.resolve(ctx, "a", c, memoryTK(nil)); !errors.Is(err, errTKStorage) {
				t.Fatal("写失败不能返回成功")
			}
			live, e := q.resolve(ctx, "a", c, m)
			if e != nil || live.Source != "live" || len(m) != 1 {
				t.Fatal(e)
			}
			status = 503
			if v, e := q.resolve(ctx, "a", c, m); e != nil || v.Source != "cache" {
				t.Fatal(e)
			}
			q.refresh = true
			if v, e := q.resolve(ctx, "a", c, m); e != nil || v.Source != "fallback" || !v.At.Equal(live.At) {
				t.Fatal(e)
			}
			if _, e := q.resolve(ctx, "b", c, m); e == nil {
				t.Fatal("跨组织缓存")
			}
			status = 403
			if _, e := q.resolve(ctx, "a", c, m); e == nil {
				t.Fatal("权限拒绝不应回退")
			}
		})
	}
}
func TestTKScope(t *testing.T) {
	for kind, s := range map[string]string{"category-tree": "site=US", "category-metadata": "site=TH&cid=1&shop_ids=", "warehouses": "shop_ids=0", "brands": "shop_id=2,3", "price-templates": "page_size=21", "manufacturers": "shop_id=1&refresh=x"} {
		args, _ := url.ParseQuery(s)
		if _, e := parseTKQuery(kind, args); e == nil {
			t.Fatal(kind)
		}
	}
	q := tkQuery{shops: []int64{2}, site: "TH"}
	rows := []db.ShopRow{{ExternalShopID: "2", Provider: "miaoshou", Platform: "tiktok", Site: "TH", AuthState: "active", PublishEnabled: true}}
	if !q.allowed(rows) {
		t.Fatal("店铺应可用")
	}
	rows[0].Platform = "shopee"
	if q.allowed(rows) {
		t.Fatal("平台不符")
	}
}

func TestTKShopConfig(t *testing.T) {
	c := collectBoxConfig{
		CollectBoxDetailShopList: []miaoshou.CollectBoxDetailShop{{ShopID: 1, Site: "TH", BrandID: "A"}, {ShopID: 2, Site: "TH", BrandID: "B"}},
		SKUMap:                   map[string]miaoshou.CollectBoxSKU{";1;2;": {ShopIDToWarehouseIDAndStockMap: map[string]map[string]string{"1": {"100": "5"}, "2": {"200": "6"}}}},
	}
	got, e := configForShop(c, 2)
	stock := got.SKUMap[";1;2;"].ShopIDToWarehouseIDAndStockMap
	if e != nil || len(got.CollectBoxDetailShopList) != 1 || got.BrandID != "B" || len(stock) != 1 || stock["2"]["200"] != "6" {
		t.Fatal("目标店铺的品牌和库存未隔离")
	}
	if _, e := configForShop(c, 3); e == nil {
		t.Fatal("不允许使用未配置店铺")
	}
	if _, e := configForShop(c, 1); e != nil {
		t.Fatal("原始配置被修改")
	}
}

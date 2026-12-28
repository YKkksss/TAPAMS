package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strconv"
	"strings"
	"testing"

	"github.com/google/uuid"
	"tapams/server/internal/db"
	m "tapams/server/internal/miaoshou"
)

func TestCollectSelection(t *testing.T) {
	a := db.DraftTarget{Draft: uuid.New(), Revision: 2, Shop: uuid.New(), Expected: strings.Repeat("a", 64)}
	b := a
	b.Shop = uuid.New()
	for _, in := range []collectInput{{Target: &a, Confirm: true}, {Targets: []db.DraftTarget{a, b}, Confirm: true}} {
		if _, ok := in.selected(); !ok {
			t.Fatal("应接受本稿的单店或多店")
		}
	}
	for _, change := range []func(*collectInput){
		func(in *collectInput) { in.Target = &a },
		func(in *collectInput) { in.Confirm = false },
		func(in *collectInput) { in.Targets[1].Draft = uuid.New() },
		func(in *collectInput) { in.Targets[1].Expected = "" },
		func(in *collectInput) { in.Targets[1].Revision++ },
		func(in *collectInput) { in.Targets[1].Shop = a.Shop },
	} {
		in := collectInput{Targets: []db.DraftTarget{a, b}, Confirm: true}
		change(&in)
		if _, ok := in.selected(); ok {
			t.Fatal("禁止跨稿、跨版本、重复、未确认或缺少预检的提交")
		}
	}
}

func groupFixture(id int64, price float64) collectEntry {
	key := strconv.FormatInt(id, 10)
	item := m.CollectBoxItemDetail{
		ShopID: id, Site: "TH", EditModel: "shop", CID: "32", BrandID: "0", Title: strings.Repeat("ก", 26),
		Weight: 0.3, PackageWidth: 28, PackageLength: 36, PackageHeight: 2,
		Notes: "ทดสอบ", ImgURLs: []string{"https://example.org/a.jpg"},
		CollectBoxDetailShopList: []m.CollectBoxDetailShop{{ShopID: id, Site: "TH"}},
		SKUMap: map[string]m.CollectBoxSKU{";" + key + ";3;": {
			ItemNum: "A", Price: price, Stock: int(id),
			ShopIDToWarehouseIDAndStockMap: map[string]map[string]string{key: {"W" + key: key}},
		}},
	}
	return collectEntry{plan: singlePlan{item: item}}
}

func TestSharedCollect(t *testing.T) {
	for _, change := range []string{"", "漏店", "多店", "重复", "错详情", "陌生标题", "未保存", "保存后价格错误", "创建无回执"} {
		t.Run("多店同稿"+change, func(t *testing.T) {
			entries := []collectEntry{groupFixture(21, 88), groupFixture(29, 92)}
			entries[1].plan.item.Title += " ขาย"
			want := []int64{21, 29}
			creates, saves, publishes := 0, 0, 0
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch {
				case strings.HasSuffix(r.URL.Path, "/create_collect_box_item"):
					creates++
					var req m.CollectBoxCreateRequest
					if json.NewDecoder(r.Body).Decode(&req) != nil || !slices.Equal(req.ShopIDs, want) || len(req.ItemDetail.CollectBoxDetailShopList) != 2 || req.ItemDetail.ShopID != 0 {
						t.Error("只允许一次创建勾选的两个店铺")
					}
					stock := req.ItemDetail.SKUMap[";21;3;"].ShopIDToWarehouseIDAndStockMap
					if len(stock) != 2 || stock["21"]["W21"] != "21" || stock["29"]["W29"] != "29" {
						t.Error("应按货号匹配不同销售规格的库存")
					}
					if change != "创建无回执" {
						w.Write([]byte(`{"result":"success","data":{"detailId":77}}`))
					}
				case strings.HasSuffix(r.URL.Path, "/get_shop_collect_item_info"):
					var req struct{ DetailID, ShopID int64 }
					if json.NewDecoder(r.Body).Decode(&req) != nil || req.DetailID != 77 || !slices.Contains(want, req.ShopID) {
						t.Error("只能查询本次创建的店铺")
					}
					got := entries[0].plan.item
					if req.ShopID == 29 && saves > 0 && change != "保存后价格错误" {
						got = entries[1].plan.item
					}
					got.DetailID, got.ShopID = 77, req.ShopID
					scope := []int64{29, 21}
					switch change {
					case "漏店":
						scope = scope[1:]
					case "多店":
						scope = append(scope, 30)
					case "重复":
						scope[0] = 21
					case "陌生标题":
						got.Title = "已由其他人修改"
					case "错详情":
						got.DetailID = 99
					}
					json.NewEncoder(w).Encode(map[string]interface{}{"result": "success", "data": map[string]interface{}{"claimToShopIds": scope, "ossMd5": "version", "shopCollectItemInfo": got}})
				case strings.HasSuffix(r.URL.Path, "/save_shop_collect_item_info"):
					saves++
					var req struct {
						ShopID, DetailID    int64
						OssMd5              string
						ShopCollectItemInfo m.CollectBoxItemDetail
					}
					if json.NewDecoder(r.Body).Decode(&req) != nil || req.ShopID != 29 || req.DetailID != 77 || req.OssMd5 != "version" || req.ShopCollectItemInfo.Title != entries[1].plan.item.Title || req.ShopCollectItemInfo.SKUMap[";29;3;"].Price != 92 {
						t.Error("未按第二家店的规格和价格保存")
					}
					if change != "未保存" {
						w.Write([]byte(`{"result":"success","data":{"ossMd5":"updated"}}`))
					}
				case strings.HasSuffix(r.URL.Path, "/save_move_collect_task"):
					publishes++
					var req m.CollectBoxPublishRequest
					if json.NewDecoder(r.Body).Decode(&req) != nil || !slices.Equal(req.ShopIDs, want) || !slices.Equal(req.DetailIDs, []int64{77}) {
						t.Error("上架必须只包含本次详情和勾选的店铺")
					}
					w.Write([]byte(`{"result":"success"}`))
				default:
					t.Error("发生额外请求")
				}
			}))
			defer server.Close()
			client := m.Client{HTTP: server.Client(), BaseURL: server.URL, AppKey: "test", AppSecret: "test"}
			id, verified, err := createCollectGroup(context.Background(), nil, "", client, entries)
			if creates != 1 || publishes != 0 || saves > 1 || verified != (change == "") || (err == nil) != verified || (id == 77) != (change != "创建无回执") {
				t.Fatal(creates, saves, publishes, id, verified, err)
			}
			if change == "" {
				if saves != 1 || sendCollectPublish(context.Background(), client, want, id).Status != "accepted" || publishes != 1 {
					t.Fatal("核验通过才允许提交一次上架")
				}
			} else if change != "未保存" && change != "保存后价格错误" && saves != 0 {
				t.Fatal("范围不确定时不能保存")
			}
		})
	}
}

func TestCollectGroupBrands(t *testing.T) {
	a, b := groupFixture(12, 88), groupFixture(33, 99)
	a.plan.item.CollectBoxDetailShopList[0].BrandID = "1"
	b.plan.item.CollectBoxDetailShopList[0].BrandID = "2"
	req, items, err := groupRequest([]collectEntry{a, b})
	if err != nil || req.ItemDetail.BrandID != "" || items[0].BrandID != "1" || items[1].BrandID != "2" {
		t.Fatal("多店不同品牌须按店指定")
	}
}

func TestCollectGroupMismatch(t *testing.T) {
	a, b := groupFixture(12, 88), groupFixture(33, 99)
	b.plan.item.SKUMap[";33;3;"] = m.CollectBoxSKU{ItemNum: "B"}
	for _, entries := range [][]collectEntry{{a, a}, {a, b}} {
		if _, _, err := groupRequest(entries); err == nil {
			t.Fatal("不能合并重复店铺或不同货号")
		}
	}
}

func TestCollectGroupWarehouseStock(t *testing.T) {
	a, b := groupFixture(12, 88), groupFixture(33, 99)
	first := a.plan.item.SKUMap[";12;3;"]
	first.Stock = 0
	first.ShopIDToWarehouseIDAndStockMap["12"]["W12"] = "0"
	a.plan.item.SKUMap[";12;3;"] = first
	second := b.plan.item.SKUMap[";33;3;"]
	second.ShopIDToWarehouseIDAndStockMap["33"] = map[string]string{"W1": "11", "W2": "22"}
	req, _, err := groupRequest([]collectEntry{a, b})
	if err != nil || req.ItemDetail.SKUMap[";12;3;"].Stock != 33 {
		t.Fatalf("零库存和多仓库存合并错误: %v", err)
	}
	for _, invalid := range []string{"", "-1", "10", "11.5"} {
		second.ShopIDToWarehouseIDAndStockMap["33"]["W1"] = invalid
		if _, _, err := groupRequest([]collectEntry{a, b}); err == nil {
			t.Errorf("未拦截非法或与本店总数不符的仓库库存 %q", invalid)
		}
	}
}

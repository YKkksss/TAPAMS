package miaoshou

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestListShopsSignsAndPaginates(t *testing.T) {
	calls := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		if r.Method != "POST" || r.URL.Path != shopListPath || r.Header.Get("x-app-key") != "ak-test" || r.Header.Get("x-sign") == "" || r.Header.Get("x-timestamp") == "" {
			t.Fatal("签名请求头或路径缺失")
		}
		var body map[string]any
		if json.NewDecoder(r.Body).Decode(&body) != nil || body["platform"] != "pddkj" || body["site"] != "PDDKJ" {
			t.Fatal("请求参数错误")
		}
		page := int(body["pageNo"].(float64))
		if page == 1 {
			w.WriteHeader(200)
			_, _ = w.Write([]byte(`{"result":"success","code":"success","data":{"shopList":[{"shopId":123,"site":"PDDKJ","platform":"pddkj","platformShopName":"全托主店","status":"active"}]}}`))
			return
		}
		_, _ = w.Write([]byte(`{"result":"success","code":"success","data":{"shopList":[]}}`))
	}))
	defer server.Close()
	shops, err := (Client{AppKey: "ak-test", AppSecret: "secret", BaseURL: server.URL}).ListShops(context.Background(), "pddkj", "PDDKJ")
	if err != nil || len(shops) != 1 || shops[0].ExternalID != "123" || calls != 1 {
		t.Fatalf("结果不符: %v %#v calls=%d", err, shops, calls)
	}
}

func TestCommonCollectBoxReadOnlyEndpoints(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.Header.Get("x-app-key") != "ak-test" || r.Header.Get("x-sign") == "" || r.Header.Get("x-timestamp") == "" {
			t.Fatal("公共采集箱请求缺少签名头")
		}
		if r.URL.Path == commonCollectBoxListPath {
			_, _ = w.Write([]byte(`{"result":"success","code":"success","data":{"detailList":[{"commonCollectBoxDetailId":123,"title":"测试","sourceList":[{"sourceItemId":"source-1"}]}],"total":1}}`))
			return
		}
		if r.URL.Path == commonCollectBoxDetailPath {
			_, _ = w.Write([]byte(`{"result":"success","code":"success","data":{"editCommonCollectBoxDetail":{"imgUrls":["https://img.example/a.jpg"]}}}`))
			return
		}
		http.NotFound(w, r)
	}))
	defer server.Close()
	client := Client{AppKey: "ak-test", AppSecret: "secret", BaseURL: server.URL}
	page, err := client.ListCommonCollectBox(context.Background(), 1, 50, "noClaimed", "")
	if err != nil || len(page.DetailList) != 1 || page.Total != 1 {
		t.Fatalf("列表读取失败: %#v %#v", page, err)
	}
	detail, err := client.GetCommonCollectBoxDetail(context.Background(), "123")
	if err != nil || !strings.Contains(string(detail), "imgUrls") {
		t.Fatalf("详情读取失败: %s %v", detail, err)
	}
}

func TestCategoryMetadataAndShopCollectDetailAreReadOnlySignedCalls(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.Header.Get("x-app-key") != "ak-test" || r.Header.Get("x-sign") == "" {
			t.Fatal("妙手只读接口缺少签名头")
		}
		if r.URL.Path == categoryMetadataPath {
			var body struct {
				Site    string  `json:"site"`
				CID     int64   `json:"cid"`
				ShopIDs []int64 `json:"shopIds"`
			}
			if json.NewDecoder(r.Body).Decode(&body) != nil || body.Site != "TH" || body.CID != 12345 || len(body.ShopIDs) != 1 || body.ShopIDs[0] != 9001 {
				t.Fatal("类目属性请求参数错误")
			}
			_, _ = w.Write([]byte(`{"result":"success","code":"success","data":{"categoryMetadata":{"categorySaleAttrList":[{"attrId":"color"}],"categoryProductAttrList":[{"attrId":"material"}]}}}`))
			return
		}
		if r.URL.Path == categoryTreePath {
			var body struct {
				Site string `json:"site"`
			}
			if json.NewDecoder(r.Body).Decode(&body) != nil || body.Site != "TH" {
				t.Fatal("类目树请求参数错误")
			}
			_, _ = w.Write([]byte(`{"result":"success","code":"success","data":{"cateTree":{"1":{"cid":12345,"name":"T-Shirts","nameChinese":"T恤","isLastLevel":"true","children":{}}}}}`))
			return
		}
		if r.URL.Path == shopCollectItemInfoPath {
			var body struct {
				DetailID int64 `json:"detailId"`
				ShopID   int64 `json:"shopId"`
			}
			if json.NewDecoder(r.Body).Decode(&body) != nil || body.DetailID != 777 || body.ShopID != 9001 {
				t.Fatal("采集箱详情请求参数错误")
			}
			_, _ = w.Write([]byte(`{"result":"success","code":"success","data":{"shopCollectItemInfo":{"detailId":777,"shopId":9001}}}`))
			return
		}
		http.NotFound(w, r)
	}))
	defer server.Close()
	client := Client{AppKey: "ak-test", AppSecret: "secret", BaseURL: server.URL}
	metadata, err := client.GetCategoryMetadata(context.Background(), "TH", 12345, []int64{9001})
	if err != nil || !strings.Contains(string(metadata), "categorySaleAttrList") {
		t.Fatalf("类目元数据读取失败: %s %v", metadata, err)
	}
	tree, err := client.GetCategoryTreeBySite(context.Background(), "TH")
	if err != nil || !strings.Contains(string(tree), "cateTree") || !strings.Contains(string(tree), "12345") {
		t.Fatalf("类目树读取失败: %s %v", tree, err)
	}
	detail, err := client.GetShopCollectItemInfo(context.Background(), 777, 9001)
	if err != nil || !strings.Contains(string(detail), "shopCollectItemInfo") {
		t.Fatalf("采集箱店铺详情读取失败: %s %v", detail, err)
	}
}

func TestCreateCollectBoxProductSignsAndReadsDetailID(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.URL.Path != createCollectBoxItemPath || r.Header.Get("x-app-key") != "ak-test" || r.Header.Get("x-sign") == "" || r.Header.Get("x-timestamp") == "" {
			t.Fatal("创建采集箱请求缺少签名头或路径错误")
		}
		var body struct {
			ShopIDs    []int64              `json:"shopIds"`
			ItemDetail CollectBoxItemDetail `json:"itemDetail"`
		}
		if json.NewDecoder(r.Body).Decode(&body) != nil || len(body.ShopIDs) != 1 || body.ShopIDs[0] != 123 || body.ItemDetail.CID != "789" || len(body.ItemDetail.ImgURLs) != 1 {
			t.Fatal("创建采集箱请求体不符合契约")
		}
		_, _ = w.Write([]byte(`{"result":"success","code":"success","data":{"detailId":987654321}}`))
	}))
	defer server.Close()
	client := Client{AppKey: "ak-test", AppSecret: "secret", BaseURL: server.URL}
	id, err := client.CreateCollectBoxProduct(context.Background(), CollectBoxCreateRequest{
		ShopIDs: []int64{123},
		ItemDetail: CollectBoxItemDetail{
			Title:   "เด็กเสื้อยืดลายกราฟิกฤดูร้อน",
			Notes:   "รายละเอียดสินค้า",
			ImgURLs: []string{"https://img.example/main.jpg"},
			Weight:  0.18, PackageLength: 30, PackageWidth: 20, PackageHeight: 4, CID: "789",
		},
	})
	if err != nil || id != 987654321 {
		t.Fatalf("创建采集箱响应解析失败: id=%d err=%v", id, err)
	}
}

func TestCreateCollectBoxProductRejectsIncompletePayload(t *testing.T) {
	client := Client{AppKey: "ak-test", AppSecret: "secret"}
	_, err := client.CreateCollectBoxProduct(context.Background(), CollectBoxCreateRequest{ShopIDs: []int64{123}, ItemDetail: CollectBoxItemDetail{Title: "短标题"}})
	if err == nil {
		t.Fatal("不完整采集箱请求不应通过客户端校验")
	}
}

func TestPublishCollectBoxProductsSignsAndSendsIDs(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.URL.Path != publishCollectBoxPath || r.Header.Get("x-app-key") != "ak-test" || r.Header.Get("x-sign") == "" || r.Header.Get("x-timestamp") == "" {
			t.Fatal("发布采集箱请求缺少签名头或路径错误")
		}
		var body CollectBoxPublishRequest
		if json.NewDecoder(r.Body).Decode(&body) != nil || len(body.ShopIDs) != 1 || body.ShopIDs[0] != 123 || len(body.DetailIDs) != 2 || body.DetailIDs[1] != 987654322 {
			t.Fatal("发布采集箱请求体不符合契约")
		}
		_, _ = w.Write([]byte(`{"result":"success","code":"success"}`))
	}))
	defer server.Close()
	client := Client{AppKey: "ak-test", AppSecret: "secret", BaseURL: server.URL}
	if err := client.PublishCollectBoxProducts(context.Background(), CollectBoxPublishRequest{ShopIDs: []int64{123}, DetailIDs: []int64{987654321, 987654322}}); err != nil {
		t.Fatalf("发布采集箱响应处理失败: %v", err)
	}
}

func TestPublishCollectBoxProductsRejectsProviderFailure(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != publishCollectBoxPath {
			t.Fatal("发布请求路径错误")
		}
		_, _ = w.Write([]byte(`{"result":"error","code":"SHOP_NOT_READY","reason":"店铺未准备好"}`))
	}))
	defer server.Close()
	client := Client{AppKey: "ak-test", AppSecret: "secret", BaseURL: server.URL}
	err := client.PublishCollectBoxProducts(context.Background(), CollectBoxPublishRequest{ShopIDs: []int64{123}, DetailIDs: []int64{987654321}})
	if err == nil || !strings.Contains(err.Error(), "SHOP_NOT_READY") {
		t.Fatalf("正式发布失败原因未保留: %v", err)
	}
}

func TestListShopsDoesNotExposeProviderBody(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(401)
		_, _ = w.Write([]byte(`{"message":"ak-test secret"}`))
	}))
	defer server.Close()
	_, err := (Client{AppKey: "ak-test", AppSecret: "secret", BaseURL: server.URL}).ListShops(context.Background(), "pddkj", "PDDKJ")
	if err == nil || strings.Contains(err.Error(), "secret") || strings.Contains(err.Error(), "ak-test") {
		t.Fatalf("错误泄漏凭据: %v", err)
	}
}

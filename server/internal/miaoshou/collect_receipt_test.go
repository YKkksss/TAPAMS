package miaoshou

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestProductSpaceReceipt(t *testing.T) {
	for _, tc := range []struct {
		path string
		ok   bool
	}{
		{"https://images.example/x.jpg", true}, {"https://images.example/x.jpg?token=1", false}, {"/x.jpg", false},
	} {
		calls := 0
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			calls++
			var p PictureRequest
			if r.URL.Path != "/open/v1/product/picture/picture_space/upload_picture_link" || json.NewDecoder(r.Body).Decode(&p) != nil || p.Scene != "product" || p.URL != "https://source.example/x.jpg?temporary=1" {
				t.Error("转存场景不符")
			}
			_ = json.NewEncoder(w).Encode(PictureResult{Result: "success", Code: "success", Data: PictureReceipt{ID: 15, Path: tc.path, Width: 1000, Height: 1000}})
		}))
		c := Client{AppKey: "test", AppSecret: "dummy", BaseURL: server.URL}
		_, e := c.UploadProductPicture(context.Background(), "https://source.example/x.jpg?temporary=1")
		server.Close()
		if (e == nil) != tc.ok || calls != 1 {
			t.Fatal("临时或不完整链接不能用于创建", e)
		}
	}
}

func TestSingleCollectReceipt(t *testing.T) {
	for _, v := range []struct {
		result, code string
		ok           bool
	}{
		{"", "", false}, {"error", "success", false}, {"success", "denied", false}, {"success", "success", true}, {"success", "0", true},
	} {
		if writeAccepted(v.result, v.code) != v.ok {
			t.Fatal("写入状态不明确", v)
		}
	}
	calls := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		if r.URL.Path != shopCollectItemInfoPath {
			t.Error("核验只能查询")
		}
		_, _ = w.Write([]byte(`{"result":"success","code":"success","data":{"claimToShopIds":[12],"shopCollectItemInfo":{"shopId":12,"site":"TH","title":"example","cid":"32","detailId":10,"skuMap":{";1;2;":{}}}}}`))
	}))
	defer server.Close()
	client := Client{AppKey: "test", AppSecret: "dummy", BaseURL: server.URL}
	expected := CollectReceipt{ShopID: 12, Title: "example", DetailID: 10, CID: "32", SKUCount: 1}
	if _, err := client.VerifyCollectReceipt(context.Background(), expected); err != nil {
		t.Fatal(err)
	}
	expected.ShopID = 13
	if _, err := client.VerifyCollectReceipt(context.Background(), expected); err == nil || calls != 2 {
		t.Fatal("禁止绑定其他店铺或自动重试")
	}
}

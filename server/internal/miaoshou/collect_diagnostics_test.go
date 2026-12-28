package miaoshou

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestCollectHTTPDiagnostics(t *testing.T) {
	for _, tc := range []struct {
		status         int
		body, code     string
		rejected, hint bool
	}{
		{500, `{"result":"fail","code":932,"reason":"站点参数不正确"}`, "932", false, false},
		{400, `{"result":"error","code":"BAD","message":"参数错误"}`, "BAD", true, false},
		{400, `{"code":"BAD","data":{"detailId":55}}`, "BAD", false, true},
		{409, `{}`, "HTTP_409", false, false},
		{504, `<html>Timeout</html>`, "HTTP_504", false, false},
	} {
		_, err := collectResponse(tc.status, []byte(tc.body))
		if err == nil || errors.Is(err, ErrRequestRejected) != tc.rejected || CollectErrorCode(err) != tc.code || HasCollectDetailHint(err) != tc.hint {
			t.Fatalf("错误回执分类不正确 %d %v", tc.status, err)
		}
		if tc.status == 500 && !strings.Contains(CollectDiagnostic(err), "站点参数不正确") {
			t.Fatal("应保留 HTTP 500 业务原因")
		}
	}
	data, err := collectResponse(200, []byte(`{"result":"success","code":0,"data":{"detailId":9007199254740993}}`))
	if err != nil || !strings.Contains(string(data), `"code":"0"`) || !strings.Contains(string(data), "9007199254740993") {
		t.Fatal("数字状态码和详情号解析错误")
	}
}

func TestCheckCollectConflict(t *testing.T) {
	for _, tc := range []struct {
		body string
		want error
	}{
		{`{"result":"success","data":{"detailList":[]}}`, nil},
		{`{"result":"success","data":{"detailList":[{"title":"A 110001","collectBoxDetailShopList":[{"shopId":"12"}]}]}}`, ErrPossibleCollect},
		{`{"result":"success","data":{"detailList":[{"itemNum":"sku-110001"}]}}`, ErrPossibleCollect},
		{`{"result":"success","data":{"detailList":[{"title":"A 110001","collectBoxDetailShopList":[{"shopId":23}]}]}}`, nil},
		{`{"result":"success","data":{}}`, ErrUnavailable},
	} {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			var request struct {
				PageNo, PageSize int
				Filter           map[string]string
			}
			if r.URL.Path != collectSearchPath || json.NewDecoder(r.Body).Decode(&request) != nil || request.PageNo != 1 || request.PageSize != 500 || len(request.Filter) > 0 {
				t.Error("仅允许无状态过滤的采集箱列表查询")
			}
			w.Write([]byte(tc.body))
		}))
		client := Client{AppKey: "test", AppSecret: "test", BaseURL: srv.URL, HTTP: srv.Client()}
		err := client.CheckCollectConflict(t.Context(), "110001", map[string]bool{"12": true})
		srv.Close()
		if !errors.Is(err, tc.want) {
			t.Fatal(err, tc.want)
		}
	}
}

func TestCollectErrorsAndPublishReason(t *testing.T) {
	for _, item := range []struct {
		response string
		rejected bool
		want     string
	}{
		{`{"result":"error","code":"SKU_42","reason":"规格不存在"}`, true, "规格不存在"},
		{`{"result":"fail","code":"SKU_42","message":"https://example.org/private?token=abc"}`, true, "已隐藏"},
		{`{"result":"error","code":"SKU_42","data":{"detailId":15}}`, false, "SKU_42"},
	} {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.Write([]byte(item.response)) }))
		client := Client{AppKey: "test", AppSecret: "test", BaseURL: srv.URL, HTTP: srv.Client()}
		err := client.doSignedJSON(t.Context(), createCollectBoxItemPath, struct{}{}, new(struct{}))
		srv.Close()
		if errors.Is(err, ErrRequestRejected) != item.rejected || CollectErrorCode(err) != "SKU_42" || !strings.Contains(CollectDiagnostic(err), item.want) || strings.Contains(CollectDiagnostic(err), "private") {
			t.Fatal("错误分类或脱敏不正确", err)
		}
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte(`{"result":"success","data":{"moveCollectDetailList":[{"shopId":11,"collectBoxDetailId":81,"status":"success"},{"shopId":12,"collectBoxDetailId":81,"status":"fail","reason":"店铺仓库无效"}]}}`))
	}))
	defer srv.Close()
	client := Client{AppKey: "test", AppSecret: "test", BaseURL: srv.URL, HTTP: srv.Client()}
	status, reason, err := client.CollectPublishResult(t.Context(), 12, "81")
	if err != nil || status != "fail" || reason != "店铺仓库无效" {
		t.Fatalf("错误地使用了其他店铺的结果 %s %s %v", status, reason, err)
	}
}

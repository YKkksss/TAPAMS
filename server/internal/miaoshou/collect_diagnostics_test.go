package miaoshou

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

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

package miaoshou

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestCollectPublishStatusMatchesExactReceipt(t *testing.T) {
	for _, tc := range []struct{ items, want string }{
		{`{"shopId":"2","collectBoxDetailId":"77","status":"success"},{"shopId":"1","collectBoxDetailId":"88","status":"success"},{"shopId":"1","collectBoxDetailId":"77","site":"TH","status":"processing"}`, "processing"},
		{`{"shopId":1,"collectBoxDetailId":77,"status":"success"}`, "success"},
		{`{"shopId":"1","collectBoxDetailId":"77","site":"VN","status":"success"}`, ""},
		{`{"shopId":"1","collectBoxDetailId":"77","status":"fail"},{"shopId":"1","collectBoxDetailId":"77","status":"success"}`, ""},
		{"", ""},
	} {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			var body struct{ PageNo, PageSize int }
			if r.URL.Path != publishRecordsPath || r.Header.Get("x-sign") == "" || json.NewDecoder(r.Body).Decode(&body) != nil || body.PageNo != 1 || body.PageSize != 20 {
				t.Error("查询契约不符")
			}
			w.Write([]byte(`{"result":"success","data":{"moveCollectDetailList":[` + tc.items + `]}}`))
		}))
		client := Client{HTTP: srv.Client(), BaseURL: srv.URL, AppKey: "test", AppSecret: "test"}
		status, err := client.CollectPublishStatus(context.Background(), 1, "77")
		srv.Close()
		if err != nil || status != tc.want {
			t.Fatal(status, err)
		}
	}
}

package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"net/http/httptest"
	"testing"
)

func TestRouter(t *testing.T) {
	for _, test := range []struct {
		method, path string
		unavailable  bool
		status       int
		code         string
	}{
		{"GET", "/healthz", true, 200, ""},
		{"GET", "/readyz", false, 200, ""},
		{"GET", "/readyz", true, 503, "NOT_READY"},
		{"GET", "/api/v1/shops", false, 401, "SESSION_EXPIRED"},
		{"POST", "/healthz", false, 405, "METHOD_NOT_ALLOWED"},
	} {
		t.Run(test.method+test.path, func(t *testing.T) {
			router := Router(func(context.Context) error {
				if test.unavailable {
					return errors.New("依赖未连接")
				}
				return nil
			}, nil)
			w := httptest.NewRecorder()
			router.ServeHTTP(w, httptest.NewRequest(test.method, test.path, nil))
			id := w.Header().Get("X-Request-ID")
			var body map[string]string
			if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
				t.Fatal(err)
			}
			if id == "" || w.Code != test.status || body["code"] != test.code {
				t.Fatalf("响应不符合约定: %d %s", w.Code, w.Body)
			}
			if test.status >= 400 && (body["request_id"] != id || body["action"] == "" || body["message"] == "") {
				t.Fatalf("错误响应缺少追踪信息: %v", body)
			}
		})
	}
}

package httpapi

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"

	"tapams/server/internal/events"
)

func TestEventsRequiresBearerToken(t *testing.T) {
	router := RouterWithTasksAndEvents(func(context.Context) error { return nil }, nil, nil, nil, events.New(nil))
	req := httptest.NewRequest(http.MethodGet, "/api/v1/events", nil)
	res := httptest.NewRecorder()
	router.ServeHTTP(res, req)
	if res.Code != http.StatusUnauthorized {
		t.Fatalf("缺少 Bearer Token 应返回 401，实际为 %d", res.Code)
	}
}

func TestEventsRejectsInvalidLastEventIDBeforeStreaming(t *testing.T) {
	// 单独验证事件处理器；完整路由会先拒绝无效的测试令牌。
	router := gin.New()
	registerEvents(router, nil, events.New(nil))
	req := httptest.NewRequest(http.MethodGet, "/api/v1/events", nil)
	req.Header.Set("Authorization", "Bearer test")
	req.Header.Set("Last-Event-ID", "evt-invalid")
	res := httptest.NewRecorder()
	router.ServeHTTP(res, req)
	if res.Code != http.StatusBadRequest {
		t.Fatalf("非法 Last-Event-ID 应返回 400，实际为 %d", res.Code)
	}
}

func TestEventsRejectsDuplicateAuthorization(t *testing.T) {
	router := RouterWithTasksAndEvents(func(context.Context) error { return nil }, nil, nil, nil, events.New(nil))
	req := httptest.NewRequest(http.MethodGet, "/api/v1/events", nil)
	req.Header.Add("Authorization", "Bearer test")
	req.Header.Add("Authorization", "Bearer test-2")
	res := httptest.NewRecorder()
	router.ServeHTTP(res, req)
	if res.Code != http.StatusUnauthorized {
		t.Fatalf("重复 Authorization 应返回 401，实际为 %d", res.Code)
	}
}

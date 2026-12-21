package httpapi

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"

	"tapams/server/internal/events"
	"tapams/server/internal/identity"
)

func registerEvents(r *gin.Engine, identityService *identity.Service, eventService *events.Service) {
	r.GET("/api/v1/events", func(c *gin.Context) {
		if c.Request.URL.RawQuery != "" || c.Request.ContentLength != 0 || len(c.Request.TransferEncoding) > 0 {
			fail(c, http.StatusBadRequest, "INVALID_ARGUMENT", "请求参数无效", "correct")
			return
		}
		scheme, token, ok := strings.Cut(c.GetHeader("Authorization"), " ")
		if !ok || !strings.EqualFold(scheme, "Bearer") || token == "" || len(c.Request.Header.Values("Authorization")) != 1 {
			fail(c, http.StatusUnauthorized, "SESSION_EXPIRED", "会话无效或已过期", "refresh")
			return
		}
		lastIDs := c.Request.Header.Values("Last-Event-ID")
		if len(lastIDs) > 1 {
			fail(c, http.StatusBadRequest, "INVALID_ARGUMENT", "Last-Event-ID 无效", "correct")
			return
		}
		var rawLastID string
		if len(lastIDs) == 1 {
			rawLastID = lastIDs[0]
		}
		after, err := events.ParseLastEventID(rawLastID)
		if err != nil {
			fail(c, http.StatusBadRequest, "INVALID_ARGUMENT", "Last-Event-ID 无效", "correct")
			return
		}
		if identityService == nil || eventService == nil {
			fail(c, http.StatusServiceUnavailable, "UPSTREAM_UNAVAILABLE", "服务暂不可用", "wait")
			return
		}
		err = eventService.Stream(c.Request.Context(), c.Writer, token, c.Writer.Header().Get("X-Request-ID"), after)
		if c.Writer.Written() || errors.Is(err, context.Canceled) {
			return
		}
		if errors.Is(err, identity.ErrCredential) {
			fail(c, http.StatusUnauthorized, "SESSION_EXPIRED", "会话无效或已过期", "refresh")
			return
		}
		if errors.Is(err, identity.ErrDenied) {
			fail(c, http.StatusForbidden, "FORBIDDEN", "没有操作权限", "contact_admin")
			return
		}
		if err != nil {
			slog.Error("SSE 读取失败", "error", err)
			fail(c, http.StatusServiceUnavailable, "UPSTREAM_UNAVAILABLE", "服务暂不可用", "wait")
			return
		}
	})
}

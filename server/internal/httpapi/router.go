package httpapi

import (
	"context"
	"log/slog"
	"net/http"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
)

func Router(ready func(context.Context) error) http.Handler {
	r := gin.New()
	r.Use(func(c *gin.Context) {
		id := uuid.NewString()
		c.Header("X-Request-ID", id)
		start := time.Now()
		c.Next()
		slog.Info("HTTP 请求", "request_id", id, "method", c.Request.Method,
			"route", c.FullPath(), "status", c.Writer.Status(), "duration", time.Since(start))
	}, gin.CustomRecovery(func(c *gin.Context, _ any) {
		fail(c, 500, "INTERNAL_ERROR", "内部错误", "contact_admin")
	}))
	r.HandleMethodNotAllowed = true
	r.NoRoute(func(c *gin.Context) {
		fail(c, 404, "NOT_FOUND", "接口不存在", "none")
	})
	r.NoMethod(func(c *gin.Context) {
		fail(c, 405, "METHOD_NOT_ALLOWED", "请求方法不支持", "correct")
	})

	r.GET("/healthz", func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"status": "ok"})
	})
	r.GET("/readyz", func(c *gin.Context) {
		if err := ready(c.Request.Context()); err != nil {
			slog.Warn("依赖未就绪", "error", err)
			fail(c, http.StatusServiceUnavailable, "NOT_READY", "服务尚未就绪", "wait")
			return
		}
		c.JSON(http.StatusOK, gin.H{"status": "ready"})
	})
	return r
}

func fail(c *gin.Context, status int, code, message, action string) {
	c.AbortWithStatusJSON(status, gin.H{
		"request_id": c.Writer.Header().Get("X-Request-ID"),
		"code":       code, "message": message, "action": action,
	})
}

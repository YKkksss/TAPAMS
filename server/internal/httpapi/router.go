package httpapi

import (
	"context"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/redis/go-redis/v9"

	"tapams/server/internal/assets"
	"tapams/server/internal/catalog"
	"tapams/server/internal/compliance"
	"tapams/server/internal/designs"
	"tapams/server/internal/events"
	"tapams/server/internal/identity"
	"tapams/server/internal/tasks"
)

func Router(ready func(context.Context) error, service *identity.Service, assetServices ...*assets.Service) http.Handler {
	var assetService *assets.Service
	if len(assetServices) > 0 {
		assetService = assetServices[0]
	}
	return routerWithServices(ready, service, assetService, nil, nil)
}

// RouterWithTasks 在保留 Router 兼容调用的同时接入 P03 设备任务接口。
func RouterWithTasks(ready func(context.Context) error, service *identity.Service, assetService *assets.Service, taskService *tasks.Service) http.Handler {
	return routerWithServices(ready, service, assetService, taskService, nil)
}

// RouterWithTasksAndEvents 在任务接口的基础上接入组织隔离的 SSE 事件流。
func RouterWithTasksAndEvents(ready func(context.Context) error, service *identity.Service, assetService *assets.Service, taskService *tasks.Service, eventService *events.Service) http.Handler {
	return routerWithServices(ready, service, assetService, taskService, eventService)
}

// RouterWithTasksAndEventsAndDesigns 接入 P07/P08 印花库闭环接口。
func RouterWithTasksAndEventsAndDesigns(ready func(context.Context) error, service *identity.Service, assetService *assets.Service, taskService *tasks.Service, eventService *events.Service, designService *designs.Service) http.Handler {
	return routerWithServicesAndDesignsAndCompliance(ready, service, assetService, taskService, eventService, designService, nil)
}

// RouterWithTasksAndEventsAndDesignsAndCompliance 接入 P10 合规、终审和发号流程。
func RouterWithTasksAndEventsAndDesignsAndCompliance(ready func(context.Context) error, service *identity.Service, assetService *assets.Service, taskService *tasks.Service, eventService *events.Service, designService *designs.Service, complianceService *compliance.Service, cache ...*redis.Client) http.Handler {
	return routerWithServicesAndDesignsAndCompliance(ready, service, assetService, taskService, eventService, designService, complianceService, cache...)
}

func routerWithServices(ready func(context.Context) error, service *identity.Service, assetService *assets.Service, taskService *tasks.Service, eventService *events.Service) http.Handler {
	return routerWithServicesAndDesignsAndCompliance(ready, service, assetService, taskService, eventService, nil, nil)
}

func routerWithServicesAndDesigns(ready func(context.Context) error, service *identity.Service, assetService *assets.Service, taskService *tasks.Service, eventService *events.Service, designService *designs.Service) http.Handler {
	return routerWithServicesAndDesignsAndCompliance(ready, service, assetService, taskService, eventService, designService, nil)
}

func routerWithServicesAndDesignsAndCompliance(ready func(context.Context) error, service *identity.Service, assetService *assets.Service, taskService *tasks.Service, eventService *events.Service, designService *designs.Service, complianceService *compliance.Service, cache ...*redis.Client) http.Handler {
	r := gin.New()
	r.Use(func(c *gin.Context) {
		id := uuid.NewString()
		c.Header("X-Request-ID", id)
		start := time.Now()
		c.Next()
		slog.Info("HTTP 请求", "request_id", id, "method", c.Request.Method,
			"route", c.FullPath(), "status", c.Writer.Status(), "duration", time.Since(start))
	}, gin.CustomRecoveryWithWriter(io.Discard, func(c *gin.Context, _ any) {
		slog.Error("请求处理异常", "request_id", c.Writer.Header().Get("X-Request-ID"))
		fail(c, 500, "INTERNAL_ERROR", "内部错误", "contact_admin")
	}))
	r.HandleMethodNotAllowed = true
	// 业务路由默认要求有效签名，具体处理器仍在业务事务内检查会话撤销、版本及数据归属。
	r.Use(func(c *gin.Context) {
		path := c.FullPath()
		if !strings.HasPrefix(path, "/api/v1/") {
			return
		}
		if c.Request.Method == http.MethodPost && (path == "/api/v1/accounts" || path == "/api/v1/sessions" || path == "/api/v1/sessions/refresh" || (service.LegacyEnabled() && path == "/api/v1/workstation/session")) {
			return
		}
		scheme, raw, ok := strings.Cut(c.GetHeader("Authorization"), " ")
		if !ok || !strings.EqualFold(scheme, "Bearer") || len(c.Request.Header.Values("Authorization")) != 1 || !service.ValidAccessSignature(raw) {
			fail(c, 401, "SESSION_EXPIRED", "请先登录或重新登录", "reauthenticate")
		}
	})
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
	registerIdentity(r, service)
	registerIntegrationCredentials(r, service)
	registerCollectionSettings(r, service)
	registerGeneralAI(r, service)
	registerCreativePrompts(r, service)
	registerEchoTik(r, service, assetService)
	registerTemu(r, service, assetService)
	registerSourceImageAssets(r, service, assetService)
	registerCatalog(r, service, catalog.New())
	registerShops(r, service)
	var dictionaries tkCache
	if len(cache) > 0 && cache[0] != nil {
		dictionaries = redisTKCache{cache[0]}
	}
	registerTKDictionaries(r, service, dictionaries)
	registerPublications(r, service, assetService)
	if assetService != nil {
		registerAssets(r, service, assetService)
		registerSources(r, service)
		if designService != nil {
			registerCreative(r, service)
			registerDrafts(r, service, dictionaries)
			registerSingleCollect(r, service, assetService, dictionaries)
			registerDesigns(r, service, designService, complianceService)
		}
		if complianceService != nil {
			registerCompliance(r, service, complianceService)
		}
	}
	if taskService != nil {
		registerTasks(r, service, taskService)
	}
	if eventService != nil {
		registerEvents(r, service, eventService)
	}
	return r
}

func fail(c *gin.Context, status int, code, message, action string) {
	c.AbortWithStatusJSON(status, gin.H{
		"request_id": c.Writer.Header().Get("X-Request-ID"),
		"code":       code, "message": message, "action": action,
	})
}

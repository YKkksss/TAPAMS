package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"mime"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"

	"tapams/server/internal/identity"
	"tapams/server/internal/tasks"
)

func registerTasks(r *gin.Engine, identityService *identity.Service, taskService *tasks.Service) {
	api := r.Group("/api/v1")
	handler := func(op string) gin.HandlerFunc { return taskHandler(identityService, taskService, op) }
	api.GET("/batches", handler("listBatches"))
	api.GET("/batches/:id", handler("getBatch"))
	api.GET("/batches/:id/steps", handler("listSteps"))
	api.POST("/batches/:id/cancel", handler("cancelBatch"))
	api.POST("/steps/:id/resume", handler("resumeStep"))
	api.POST("/steps/:id/retry", handler("retryStep"))
	group := r.Group("/api/v1/device-tasks")
	group.POST("/claim", taskHandler(identityService, taskService, "claim"))
	group.POST("/:id/heartbeat", taskHandler(identityService, taskService, "renew"))
	group.POST("/:id/submission-permit", taskHandler(identityService, taskService, "permit"))
	group.POST("/:id/result", taskHandler(identityService, taskService, "return"))
}

func taskHandler(identityService *identity.Service, taskService *tasks.Service, op string) gin.HandlerFunc {
	return func(c *gin.Context) {
		ctx, cancel := context.WithTimeout(c.Request.Context(), 30*time.Second)
		defer cancel()
		scheme, token, ok := strings.Cut(c.GetHeader("Authorization"), " ")
		if !ok || !strings.EqualFold(scheme, "Bearer") || token == "" || len(c.Request.Header.Values("Authorization")) != 1 {
			fail(c, http.StatusUnauthorized, "SESSION_EXPIRED", "会话无效或已过期", "refresh")
			return
		}
		result, err := invokeTask(ctx, c, identityService, taskService, op, token, c.Writer.Header().Get("X-Request-ID"))
		if err == nil {
			if result.status == http.StatusNoContent {
				c.Status(result.status)
			} else {
				c.JSON(result.status, result.body)
			}
			return
		}
		switch {
		case errors.Is(err, identity.ErrInput), errors.Is(err, tasks.ErrInput):
			fail(c, 400, "INVALID_ARGUMENT", "请求参数无效", "correct")
		case errors.Is(err, identity.ErrDenied):
			fail(c, 403, "FORBIDDEN", "没有操作权限", "contact_admin")
		case errors.Is(err, tasks.ErrNoTask):
			c.Status(http.StatusNoContent)
		case errors.Is(err, tasks.ErrLeaseExpired):
			fail(c, 410, "TASK_LEASE_EXPIRED", "任务租约已过期", "reclaim")
		case errors.Is(err, tasks.ErrMissing):
			fail(c, 404, "NOT_FOUND", "任务不存在", "none")
		case errors.Is(err, tasks.ErrVersion):
			fail(c, 412, "STALE_VERSION", "资源版本已变化", "refresh")
		case errors.Is(err, tasks.ErrPrecondition):
			fail(c, 428, "VERSION_REQUIRED", "需要资源版本", "refresh")
		case errors.Is(err, identity.ErrConflict):
			fail(c, 409, "IDEMPOTENCY_CONFLICT", "请求键与原操作内容不符", "correct")
		case errors.Is(err, tasks.ErrConflict):
			fail(c, 409, "TASK_CONFLICT", "当前任务状态、代次或租约不允许该操作", "refresh")
		case errors.Is(err, identity.ErrCredential):
			fail(c, 401, "SESSION_EXPIRED", "会话无效或已过期", "refresh")
		default:
			slog.Error("任务接口处理失败", "operation", op, "error", err)
			fail(c, 503, "UPSTREAM_UNAVAILABLE", "服务暂不可用", "wait")
		}
	}
}

func invokeTask(ctx context.Context, c *gin.Context, identityService *identity.Service, taskService *tasks.Service, op, token, requestID string) (assetResult, error) {
	var output assetResult
	permission := map[string]string{"claim": "claimTask", "renew": "renewTask", "permit": "authorizeSubmission", "return": "returnTask"}[op]
	if permission == "" {
		permission = op
	}
	err := identityService.Authorized(ctx, token, requestID, permission, func(sc *identity.Scope) error {
		if c.Request.Method == http.MethodGet || op == "cancelBatch" || op == "resumeStep" || op == "retryStep" {
			var err error
			output, err = control(ctx, c, sc, op)
			return err
		}
		if c.Request.URL.RawQuery != "" {
			return tasks.ErrInput
		}
		if op == "permit" || op == "claim" {
			k, err := taskKey(c)
			if err != nil {
				return err
			}
			c.Request.Header.Set("Idempotency-Key", k.String())
		}
		switch op {
		case "claim":
			var input tasks.ClaimRequest
			if err := decodeTaskJSON(c, &input); err != nil {
				return err
			}
			if err := sc.Queries().LockRuntime(ctx, sc.OrganizationID().String()); err != nil {
				return err
			}
			value, err := taskService.Claim(ctx, sc, input, c.GetHeader("Idempotency-Key"))
			output = assetResult{body: value, status: http.StatusOK}
			return err
		case "permit":
			id, err := uuid.Parse(c.Param("id"))
			if err != nil || id == uuid.Nil {
				return identity.ErrInput
			}
			var input tasks.PermitRequest
			if err := decodeTaskJSON(c, &input); err != nil {
				return err
			}
			if err := sc.Queries().LockRuntime(ctx, sc.OrganizationID().String()); err != nil {
				return err
			}
			value, err := taskService.AuthorizeSubmission(ctx, sc, id, c.GetHeader("Idempotency-Key"), input)
			output = assetResult{body: value, status: http.StatusCreated}
			return err
		case "renew":
			id, err := uuid.Parse(c.Param("id"))
			if err != nil || id == uuid.Nil {
				return identity.ErrInput
			}
			input := tasks.Heartbeat{Progress: -1}
			if err := decodeTaskJSON(c, &input); err != nil {
				return err
			}
			if err := sc.Queries().LockRuntime(ctx, sc.OrganizationID().String()); err != nil {
				return err
			}
			value, err := taskService.Renew(ctx, sc, id, input)
			output = assetResult{body: value, status: http.StatusOK}
			return err
		default:
			id, err := uuid.Parse(c.Param("id"))
			if err != nil || id == uuid.Nil {
				return identity.ErrInput
			}
			var input tasks.WorkResult
			if err := decodeTaskJSON(c, &input); err != nil {
				return err
			}
			if err := sc.Queries().LockRuntime(ctx, sc.OrganizationID().String()); err != nil {
				return err
			}
			value, err := taskService.Return(ctx, sc, id, input)
			output = assetResult{body: value, status: http.StatusOK}
			return err
		}
	})
	return output, err
}

func decodeTaskJSON(c *gin.Context, dst any) error {
	media, _, err := mime.ParseMediaType(c.GetHeader("Content-Type"))
	if err != nil || media != "application/json" {
		return identity.ErrInput
	}
	decoder := json.NewDecoder(http.MaxBytesReader(c.Writer, c.Request.Body, 128*1024))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(dst); err != nil {
		return identity.ErrInput
	}
	if err := decoder.Decode(new(any)); !errors.Is(err, io.EOF) {
		return identity.ErrInput
	}
	return nil
}

func taskKey(c *gin.Context) (uuid.UUID, error) {
	raw := c.GetHeader("Idempotency-Key")
	k, err := uuid.Parse(raw)
	if len(c.Request.Header.Values("Idempotency-Key")) != 1 || len(raw) != 36 || err != nil || k == uuid.Nil {
		return uuid.Nil, tasks.ErrInput
	}
	return k, nil
}

func control(ctx context.Context, c *gin.Context, sc *identity.Scope, op string) (assetResult, error) {
	var out assetResult
	var id uuid.UUID
	var err error
	if op != "listBatches" {
		id, err = uuid.Parse(c.Param("id"))
		if err != nil || id == uuid.Nil {
			return out, tasks.ErrInput
		}
	}
	r := c.Request
	if r.Method == "GET" {
		if r.ContentLength != 0 || len(r.TransferEncoding) > 0 {
			return out, tasks.ErrInput
		}
		f, err := taskFilter(op, r.URL.RawQuery)
		if err != nil {
			return out, err
		}
		out.status = 200
		out.body, err = tasks.Read(ctx, sc, op, id, f)
		return out, err
	}
	if r.URL.RawQuery != "" {
		return out, tasks.ErrInput
	}
	cmd := tasks.Command{Operation: op, ID: id}
	cmd.Key, err = taskKey(c)
	if err != nil {
		return out, err
	}
	headers := r.Header.Values("If-Match")
	if len(headers) == 0 {
		return out, tasks.ErrPrecondition
	}
	if len(headers) != 1 {
		return out, tasks.ErrInput
	}
	cmd.Version, err = strconv.ParseInt(strings.Trim(headers[0], "\""), 10, 64)
	if err != nil || cmd.Version < 1 || headers[0] != strconv.Quote(strconv.FormatInt(cmd.Version, 10)) {
		return out, tasks.ErrInput
	}
	if op == "resumeStep" {
		if r.ContentLength != 0 || len(r.TransferEncoding) > 0 {
			return out, tasks.ErrInput
		}
	} else if err = fields(c, map[string]any{"reason": &cmd.Reason}); err != nil {
		return out, err
	}
	out.status = 202
	out.body, err = tasks.Execute(ctx, sc, cmd)
	return out, err
}
func taskFilter(op, raw string) (tasks.Filter, error) {
	f := tasks.Filter{Limit: 20}
	q, err := url.ParseQuery(raw)
	if err != nil || op == "getBatch" && raw != "" {
		return f, tasks.ErrInput
	}
	allowed := map[string]string{"kind": "trend link upload extract generate inspect archive compose publish reconcile shop_sync production", "state": "created running succeeded partial_failed failed cancelled"}
	if op == "listSteps" {
		allowed = map[string]string{"executor": "local human cloud", "state": "blocked queued running succeeded waiting_device waiting_human waiting_external uncertain failed cancelled"}
	}
	for k, v := range q {
		if len(v) != 1 || !validText(v[0]) {
			return f, tasks.ErrInput
		}
		switch k {
		case "limit":
			n, err := strconv.Atoi(v[0])
			if err != nil || n < 1 || n > 100 {
				return f, tasks.ErrInput
			}
			f.Limit = int32(n)
		case "cursor":
			f.Cursor = v[0]
		default:
			if !slices.Contains(strings.Fields(allowed[k]), v[0]) {
				return f, tasks.ErrInput
			}
		}
	}
	f.Kind, f.State, f.Executor = q.Get("kind"), q.Get("state"), q.Get("executor")
	return f, nil
}

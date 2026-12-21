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
	"golang.org/x/time/rate"
	"tapams/server/internal/identity"
)

func registerIdentity(r *gin.Engine, s *identity.Service) {
	group := r.Group("/api/v1")
	if s.LegacyEnabled() && s.WorkstationEnabled() {
		group.POST("/workstation/session", serve(s, "connect"))
	} else if s.LegacyEnabled() {
		group.POST("/sessions", serve(s, "login"))
	} else {
		limit := rate.NewLimiter(3, 10)
		guard := func(c *gin.Context) {
			if !limit.Allow() {
				c.Header("Retry-After", "1")
				fail(c, 429, "RATE_LIMITED", "操作过于频繁，请稍后再试", "wait")
			}
		}
		group.POST("/accounts", guard, serve(s, "register"))
		group.POST("/sessions", guard, serve(s, "passwordLogin"))
	}
	group.POST("/sessions/refresh", serve(s, "refreshSession"))
	group.GET("/me", serve(s, "getMe"))
	group.DELETE("/sessions/current", serve(s, "logout"))
	group.GET("/devices", serve(s, "listDevices"))
	group.POST("/devices/current/heartbeat", serve(s, "devicePresence"))
	group.GET("/integrations", serve(s, "listIntegrations"))
	group.GET("/audit-events", serve(s, "listAudit"))
	group.GET("/usage-events", serve(s, "listUsage"))
}

func serve(s *identity.Service, op string) gin.HandlerFunc {
	return func(c *gin.Context) {
		c.Header("Cache-Control", "no-store")
		ctx, cancel := context.WithTimeout(c.Request.Context(), 5*time.Second)
		defer cancel()
		request := c.Writer.Header().Get("X-Request-ID")
		result, status, err := invoke(ctx, c, s, op, request)
		switch {
		case errors.Is(err, identity.ErrInput):
			fail(c, 400, "INVALID_ARGUMENT", "请求参数无效", "correct")
		case errors.Is(err, identity.ErrCredential):
			if op == "connect" || op == "login" || op == "passwordLogin" || op == "refreshSession" {
				fail(c, 401, "INVALID_CREDENTIAL", "凭据无效或已失效", "reauthenticate")
			} else {
				fail(c, 401, "SESSION_EXPIRED", "会话无效或已过期", "refresh")
			}
		case errors.Is(err, identity.ErrDenied):
			fail(c, 403, "FORBIDDEN", "没有操作权限", "contact_admin")
		case errors.Is(err, identity.ErrUsername):
			fail(c, 409, "USERNAME_TAKEN", "账号已被注册", "correct")
		case errors.Is(err, identity.ErrConflict):
			fail(c, 409, "IDEMPOTENCY_CONFLICT", "请求键与原操作内容不符", "correct")
		case err != nil:
			slog.Error("身份接口失败", "operation", op, "error", err)
			c.Header("Retry-After", "3")
			fail(c, 503, "UPSTREAM_UNAVAILABLE", "服务暂不可用", "wait")
		case status == 204:
			c.Status(status)
		default:
			c.JSON(status, result)
		}
	}
}

func invoke(ctx context.Context, c *gin.Context, s *identity.Service, op, request string) (any, int, error) {
	r := c.Request
	if r.Method != "GET" && r.URL.RawQuery != "" {
		return nil, 0, identity.ErrInput
	}
	switch op {
	case "register", "passwordLogin":
		var in identity.PasswordLogin
		if err := fields(c, map[string]any{"username": &in.Username, "password": &in.Password, "device_key": &in.Device, "client_version": &in.Version}); err != nil {
			return nil, 0, err
		}
		v, err := s.PasswordSession(ctx, in, op == "register", request)
		return v, 201, err
	case "connect":
		var proof identity.WorkstationProof
		err := fields(c, map[string]any{"nonce": &proof.Nonce, "timestamp": &proof.Timestamp, "client_version": &proof.Version, "signature": &proof.Signature})
		if err != nil {
			return nil, 0, err
		}
		v, err := s.Connect(ctx, proof, request)
		return v, 201, err
	case "login":
		var in identity.Login
		err := fields(c, map[string]any{"organization_code": &in.Organization, "auth_code": &in.Code, "device_key": &in.Device, "device_label": &in.Label, "client_version": &in.Version})
		if err != nil {
			return nil, 0, err
		}
		v, err := s.Login(ctx, in, request)
		return v, 201, err
	case "refreshSession":
		var token string
		if err := fields(c, map[string]any{"refresh_token": &token}); err != nil {
			return nil, 0, err
		}
		v, err := s.Refresh(ctx, token, request)
		return v, 200, err
	}
	scheme, raw, ok := strings.Cut(r.Header.Get("Authorization"), " ")
	if !ok || !strings.EqualFold(scheme, "Bearer") || len(r.Header.Values("Authorization")) != 1 {
		return nil, 0, identity.ErrCredential
	}
	var out any
	status := 200
	var presence identity.Presence
	var key uuid.UUID
	if op == "devicePresence" {
		if err := fields(c, map[string]any{"client_version": &presence.ClientVersion, "capabilities": &presence.Capabilities}); err != nil {
			return nil, 0, err
		}
		if keys := r.Header.Values("Idempotency-Key"); len(keys) > 0 {
			var err error
			key, err = uuid.Parse(keys[0])
			if err != nil || key == uuid.Nil || len(keys) != 1 || len(keys[0]) != 36 {
				return nil, 0, identity.ErrInput
			}
		}
	} else if r.ContentLength != 0 || len(r.TransferEncoding) > 0 {
		return nil, 0, identity.ErrInput
	}
	err := s.Authorized(ctx, raw, request, op, func(sc *identity.Scope) error {
		var err error
		switch op {
		case "getMe":
			if r.URL.RawQuery != "" {
				return identity.ErrInput
			}
			out = sc.Account()
		case "logout":
			status = 204
			return sc.Logout(ctx)
		case "devicePresence":
			out, err = sc.Heartbeat(ctx, presence, key)
		default:
			filter, e := parseFilter(op, r.URL.RawQuery)
			if e != nil {
				return e
			}
			out, err = sc.List(ctx, op, filter)
		}
		return err
	})
	return out, status, err
}

// P01 的三个请求体均为扁平且全必填，严格拒绝重名、大小写别名和额外字段。
func fields(c *gin.Context, dst map[string]any) error {
	media, _, err := mime.ParseMediaType(c.GetHeader("Content-Type"))
	if err != nil || media != "application/json" {
		return identity.ErrInput
	}
	d := json.NewDecoder(http.MaxBytesReader(c.Writer, c.Request.Body, 16384))
	if t, err := d.Token(); err != nil || t != json.Delim('{') {
		return identity.ErrInput
	}
	for d.More() {
		t, err := d.Token()
		name, ok := t.(string)
		if err != nil || !ok || dst[name] == nil || d.Decode(dst[name]) != nil {
			return identity.ErrInput
		}
		if v, ok := dst[name].(*string); ok && !validText(*v) {
			return identity.ErrInput
		}
		delete(dst, name)
	}
	if _, err := d.Token(); err != nil || len(dst) != 0 || d.Decode(new(any)) != io.EOF {
		return identity.ErrInput
	}
	return nil
}

func validText(v string) bool {
	return len(v) <= 2048 && strings.TrimSpace(v) != "" && !strings.ContainsAny(v, "\x00\r\n")
}

func parseFilter(op, raw string) (identity.Filter, error) {
	var f identity.Filter
	q, err := url.ParseQuery(raw)
	if err != nil {
		return f, identity.ErrInput
	}
	allowed := []string{"limit", "cursor"}
	switch op {
	case "listIntegrations":
		allowed = append(allowed, "provider")
	case "listAudit":
		allowed = append(allowed, "from", "to", "entity_id", "request_id")
	case "listUsage":
		allowed = append(allowed, "from", "to", "metric")
	}
	for k, v := range q {
		if !slices.Contains(allowed, k) || len(v) != 1 || !validText(v[0]) {
			return f, identity.ErrInput
		}
	}
	f = identity.Filter{Limit: 20, Cursor: q.Get("cursor"), Provider: q.Get("provider"), Request: q.Get("request_id"), Metric: q.Get("metric")}
	if q.Has("limit") {
		n, err := strconv.Atoi(q.Get("limit"))
		if err != nil || n < 1 || n > 100 {
			return f, identity.ErrInput
		}
		f.Limit = int32(n)
	}
	if q.Has("entity_id") {
		f.Entity, err = uuid.Parse(q.Get("entity_id"))
		if err != nil || f.Entity == uuid.Nil || len(q.Get("entity_id")) != 36 {
			return f, identity.ErrInput
		}
	}
	for k, p := range map[string]*time.Time{"from": &f.From, "to": &f.To} {
		if q.Has(k) {
			t, err := time.Parse(time.RFC3339, q.Get(k))
			if err != nil || t.IsZero() || t.Year() < 1 {
				return f, identity.ErrInput
			}
			*p = t.UTC()
		}
	}
	if !f.From.IsZero() && !f.To.IsZero() && !f.From.Before(f.To) {
		return f, identity.ErrInput
	}
	return f, nil
}

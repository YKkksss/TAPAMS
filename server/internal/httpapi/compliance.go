package httpapi

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"

	"tapams/server/internal/compliance"
	"tapams/server/internal/identity"
)

func registerCompliance(r *gin.Engine, auth *identity.Service, service *compliance.Service) {
	r.GET("/api/v1/compliance/policy", complianceHandler(auth, service, "get"))
	r.PUT("/api/v1/compliance/policy", complianceHandler(auth, service, "save"))
}

func complianceHandler(auth *identity.Service, service *compliance.Service, op string) gin.HandlerFunc {
	return func(c *gin.Context) {
		ctx, cancel := context.WithTimeout(c.Request.Context(), 30*time.Second)
		defer cancel()
		_, token, ok := strings.Cut(c.GetHeader("Authorization"), " ")
		if !ok || token == "" {
			fail(c, 401, "SESSION_EXPIRED", "会话无效或已过期", "refresh")
			return
		}
		var output any
		err := auth.Authorized(ctx, token, c.Writer.Header().Get("X-Request-ID"), "confirmSources", func(sc *identity.Scope) error {
			if op == "get" {
				var e error
				output, e = service.GetPolicy(ctx, sc)
				return e
			}
			var in compliance.PolicyInput
			if decodeAssetJSON(c, &in) != nil {
				return identity.ErrInput
			}
			var e error
			output, e = service.SavePolicy(ctx, sc, in)
			return e
		})
		switch {
		case err == nil:
			c.JSON(http.StatusOK, output)
		case errors.Is(err, identity.ErrInput), errors.Is(err, compliance.ErrInvalid):
			fail(c, 400, "INVALID_ARGUMENT", "合规策略参数无效", "correct")
		case errors.Is(err, identity.ErrDenied):
			fail(c, 403, "FORBIDDEN", "没有合规策略操作权限", "contact_admin")
		case errors.Is(err, identity.ErrCredential):
			fail(c, 401, "SESSION_EXPIRED", "会话无效或已过期", "refresh")
		default:
			fail(c, 503, "COMPLIANCE_UNAVAILABLE", "合规服务暂不可用", "wait")
		}
	}
}

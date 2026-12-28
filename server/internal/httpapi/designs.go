package httpapi

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"

	"tapams/server/internal/compliance"
	"tapams/server/internal/designs"
	"tapams/server/internal/identity"
)

func registerDesigns(r *gin.Engine, identityService *identity.Service, designService *designs.Service, complianceService *compliance.Service) {
	group := r.Group("/api/v1/designs")
	group.GET("", designHandler(identityService, designService, complianceService, "list"))
	group.POST("", designHandler(identityService, designService, complianceService, "create"))
	group.POST("/pair", designHandler(identityService, designService, complianceService, "pair"))
	group.PATCH("/:id", designHandler(identityService, designService, complianceService, "update"))
	group.DELETE("/:id", designHandler(identityService, designService, complianceService, "delete"))
	group.POST("/:id/review", designHandler(identityService, designService, complianceService, "review"))
}

func designHandler(identityService *identity.Service, designService *designs.Service, complianceService *compliance.Service, op string) gin.HandlerFunc {
	return func(c *gin.Context) {
		ctx, cancel := context.WithTimeout(c.Request.Context(), 30*time.Second)
		defer cancel()
		_, token, ok := strings.Cut(c.GetHeader("Authorization"), " ")
		if !ok || token == "" {
			fail(c, http.StatusUnauthorized, "SESSION_EXPIRED", "会话无效或已过期", "refresh")
			return
		}
		requestID := c.Writer.Header().Get("X-Request-ID")
		var output any
		err := identityService.Authorized(ctx, token, requestID, map[string]string{"list": "listSources", "create": "confirmSources", "pair": "confirmSources", "update": "confirmSources", "delete": "confirmSources", "review": "confirmSources"}[op], func(sc *identity.Scope) error {
			switch op {
			case "list":
				var e error
				output, e = designService.List(ctx, sc, c.Query("state"))
				return e
			case "create":
				var in designs.CreateInput
				if decodeAssetJSON(c, &in) != nil {
					return identity.ErrInput
				}
				var e error
				output, e = designService.Create(ctx, sc, in)
				return e
			case "pair":
				var in designs.PairInput
				if decodeAssetJSON(c, &in) != nil {
					return identity.ErrInput
				}
				var e error
				output, e = designService.Pair(ctx, sc, complianceService, in)
				return e
			case "delete":
				id, e := uuid.Parse(c.Param("id"))
				if e != nil || id == uuid.Nil {
					return identity.ErrInput
				}
				e = designService.Retire(ctx, sc, id)
				if e == nil {
					output = gin.H{"id": id, "retired": true}
				}
				return e
			case "update":
				id, e := uuid.Parse(c.Param("id"))
				if e != nil || id == uuid.Nil {
					return identity.ErrInput
				}
				var in designs.UpdateInput
				if decodeAssetJSON(c, &in) != nil {
					return identity.ErrInput
				}
				output, e = designService.Update(ctx, sc, id, in)
				return e
			case "review":
				id, e := uuid.Parse(c.Param("id"))
				if e != nil || id == uuid.Nil {
					return identity.ErrInput
				}
				var in struct {
					Decision   string `json:"decision"`
					Reason     string `json:"reason"`
					RequestKey string `json:"request_key"`
				}
				if decodeAssetJSON(c, &in) != nil {
					return identity.ErrInput
				}
				if complianceService != nil {
					output, e = complianceService.Review(ctx, sc, id, compliance.ReviewInput{Decision: in.Decision, Reason: in.Reason, RequestKey: in.RequestKey})
				} else {
					output, e = designService.Review(ctx, sc, id, in.Decision)
				}
				return e
			}
			return identity.ErrInput
		})
		switch {
		case err == nil:
			c.JSON(http.StatusOK, output)
		case errors.Is(err, identity.ErrInput), errors.Is(err, designs.ErrInvalid):
			fail(c, 400, "INVALID_ARGUMENT", "印花参数无效", "correct")
		case errors.Is(err, identity.ErrDenied):
			fail(c, 403, "FORBIDDEN", "没有印花库操作权限", "contact_admin")
		case errors.Is(err, designs.ErrMissing):
			fail(c, 404, "NOT_FOUND", "印花版本不存在", "refresh")
		case errors.Is(err, designs.ErrConflict):
			fail(c, 409, "DESIGN_CONFLICT", "印花资产未准备好或状态冲突", "refresh")
		case errors.Is(err, compliance.ErrInvalid):
			fail(c, 400, "COMPLIANCE_INVALID", "审核参数无效，驳回必须填写理由", "correct")
		case errors.Is(err, compliance.ErrMissing):
			fail(c, 404, "DESIGN_NOT_FOUND", "印花版本不存在", "refresh")
		case errors.Is(err, compliance.ErrBlocked):
			fail(c, 409, "COMPLIANCE_BLOCKED", "合规检查未通过，不能人工批准", "correct")
		case errors.Is(err, compliance.ErrConflict):
			fail(c, 409, "COMPLIANCE_CONFLICT", "该印花版本已经审核，不能重复发号", "refresh")
		case errors.Is(err, identity.ErrCredential):
			fail(c, 401, "SESSION_EXPIRED", "会话无效或已过期", "refresh")
		default:
			fail(c, 503, "UPSTREAM_UNAVAILABLE", "印花库服务暂不可用", "wait")
		}
	}
}

package httpapi

import (
	"context"
	"errors"
	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
	"strings"
	"tapams/server/internal/db"
	"tapams/server/internal/identity"
	"time"
)

func registerDrafts(r *gin.Engine, service *identity.Service) {
	handle := func(c *gin.Context) {
		ctx, cancel := context.WithTimeout(c.Request.Context(), 25*time.Second)
		defer cancel()
		_, token, _ := strings.Cut(c.GetHeader("Authorization"), " ")
		permission := "listCatalog"
		if c.Request.Method == "POST" {
			permission = "confirmSources"
		}
		var result interface{}
		err := service.Authorized(ctx, token, c.Writer.Header().Get("X-Request-ID"), permission, func(sc *identity.Scope) error {
			if c.Request.Method == "GET" {
				var e error
				result, e = sc.Queries().Drafts(ctx, sc.OrganizationID())
				return e
			}
			var d db.Draft
			if decodeLimitedJSON(c, &d, 256<<10) != nil {
				return identity.ErrInput
			}
			if e := sc.Queries().SaveDraft(ctx, sc.OrganizationID(), sc.Account().Member, d); e != nil {
				return e
			}
			result = gin.H{"id": d.ID}
			return sc.Audit(ctx, "draft.create", "product", d.ID, []byte("{}"))
		})
		switch {
		case err == nil:
			c.JSON(200, result)
		case errors.Is(err, identity.ErrCredential):
			fail(c, 401, "SESSION_EXPIRED", "会话失效", "refresh")
		case errors.Is(err, identity.ErrDenied):
			fail(c, 403, "FORBIDDEN", "操作受限", "contact_admin")
		case errors.Is(err, identity.ErrInput):
			fail(c, 400, "INVALID_ARGUMENT", "发布稿参数无效", "correct")
		case errors.Is(err, pgx.ErrNoRows):
			fail(c, 409, "DRAFT_CONFLICT", "请核对印花、商品版本与图片规格", "refresh")
		default:
			fail(c, 503, "UPSTREAM_UNAVAILABLE", "发布稿服务不可用", "wait")
		}
	}
	r.GET("/api/v1/publication-drafts", handle)
	r.POST("/api/v1/publication-drafts", handle)
}

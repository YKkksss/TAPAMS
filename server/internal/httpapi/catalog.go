package httpapi

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"tapams/server/internal/catalog"
	"tapams/server/internal/identity"
)

// 整款提交同时包含全部规格、素材索引和多语言图文，单独限制请求体。
const styleWriteMaxBytes = 5 << 20

func decodeStyleWrite(c *gin.Context, in *catalog.StyleWrite) error {
	return decodeLimitedJSON(c, in, styleWriteMaxBytes)
}

func registerCatalog(r *gin.Engine, auth *identity.Service, service *catalog.Service) {
	r.GET("/api/v1/styles", catalogHandler(auth, service, "listStyles"))
	r.POST("/api/v1/styles", catalogHandler(auth, service, "createStyle"))
	r.POST("/api/v1/styles/:id/copy", catalogHandler(auth, service, "copyStyle"))
	r.PUT("/api/v1/styles/:id", catalogHandler(auth, service, "updateStyle"))
	r.PATCH("/api/v1/styles/:id/materials", catalogHandler(auth, service, "updateMaterials"))
	r.GET("/api/v1/styles/:id", catalogHandler(auth, service, "getStyle"))
	r.DELETE("/api/v1/styles/:id", catalogHandler(auth, service, "archiveStyle"))
	r.GET("/api/v1/styles/:id/templates", catalogHandler(auth, service, "listTemplates"))
	r.POST("/api/v1/styles/:id/templates", catalogHandler(auth, service, "createTemplate"))
	r.PUT("/api/v1/templates/:id", catalogHandler(auth, service, "saveTemplate"))
	r.GET("/api/v1/templates/:id", catalogHandler(auth, service, "getTemplate"))
	r.POST("/api/v1/templates/:id/freeze", catalogHandler(auth, service, "freezeTemplate"))
	r.POST("/api/v1/templates/:id/unfreeze", catalogHandler(auth, service, "unfreezeTemplate"))
	r.DELETE("/api/v1/templates/:id", catalogHandler(auth, service, "archiveTemplate"))
}

func catalogHandler(auth *identity.Service, service *catalog.Service, op string) gin.HandlerFunc {
	return func(c *gin.Context) {
		ctx, cancel := context.WithTimeout(c.Request.Context(), 30*time.Second)
		defer cancel()
		_, token, ok := strings.Cut(c.GetHeader("Authorization"), " ")
		if !ok || token == "" {
			fail(c, 401, "SESSION_EXPIRED", "会话无效或已过期", "refresh")
			return
		}
		var output any
		err := auth.Authorized(ctx, token, c.Writer.Header().Get("X-Request-ID"), map[string]string{
			"listStyles": "listCatalog", "getStyle": "listCatalog", "listTemplates": "listCatalog", "getTemplate": "listCatalog",
			"createStyle": "manageCatalog", "copyStyle": "manageCatalog", "updateStyle": "manageCatalog", "updateMaterials": "manageCatalog", "createTemplate": "manageCatalog", "saveTemplate": "manageCatalog", "freezeTemplate": "manageCatalog", "unfreezeTemplate": "manageCatalog", "archiveStyle": "manageCatalog", "archiveTemplate": "manageCatalog",
		}[op], func(sc *identity.Scope) error {
			switch op {
			case "listStyles":
				var e error
				output, e = service.ListStyles(ctx, sc, c.Query("keyword"), c.Query("include_archived") == "true")
				return e
			case "getStyle":
				id, e := uuid.Parse(c.Param("id"))
				if e != nil {
					return identity.ErrInput
				}
				output, e = service.GetStyle(ctx, sc, id)
				return e
			case "createStyle":
				var in catalog.StyleWrite
				if decodeStyleWrite(c, &in) != nil {
					return identity.ErrInput
				}
				var e error
				output, e = service.CreateStyle(ctx, sc, in)
				return e
			case "copyStyle":
				id, e := uuid.Parse(c.Param("id"))
				if e != nil || id == uuid.Nil {
					return identity.ErrInput
				}
				var in catalog.CopyInput
				if decodeLimitedJSON(c, &in, 64<<10) != nil {
					return identity.ErrInput
				}
				output, e = service.CopyStyle(ctx, sc, id, in)
				return e
			case "updateStyle":
				id, e := uuid.Parse(c.Param("id"))
				if e != nil {
					return identity.ErrInput
				}
				var in catalog.StyleWrite
				if decodeStyleWrite(c, &in) != nil {
					return identity.ErrInput
				}
				output, e = service.UpdateStyle(ctx, sc, id, in)
				return e
			case "updateMaterials":
				id, e := uuid.Parse(c.Param("id"))
				if e != nil {
					return identity.ErrInput
				}
				var in catalog.ProductMaterialsWrite
				if decodeAssetJSON(c, &in) != nil {
					return identity.ErrInput
				}
				output, e = service.UpdateMaterials(ctx, sc, id, in)
				return e
			case "archiveStyle":
				id, e := uuid.Parse(c.Param("id"))
				if e != nil {
					return identity.ErrInput
				}
				return service.ArchiveStyle(ctx, sc, id)
			case "listTemplates":
				id, e := uuid.Parse(c.Param("id"))
				if e != nil {
					return identity.ErrInput
				}
				output, e = service.ListTemplates(ctx, sc, id)
				return e
			case "getTemplate":
				id, e := uuid.Parse(c.Param("id"))
				if e != nil {
					return identity.ErrInput
				}
				output, e = service.GetTemplate(ctx, sc, id)
				return e
			case "createTemplate":
				id, e := uuid.Parse(c.Param("id"))
				if e != nil {
					return identity.ErrInput
				}
				var in catalog.TemplateWrite
				if decodeAssetJSON(c, &in) != nil {
					return identity.ErrInput
				}
				output, e = service.CreateTemplate(ctx, sc, id, in)
				return e
			case "saveTemplate":
				id, e := uuid.Parse(c.Param("id"))
				if e != nil {
					return identity.ErrInput
				}
				var in catalog.TemplateWrite
				if decodeAssetJSON(c, &in) != nil {
					return identity.ErrInput
				}
				output, e = service.SaveTemplate(ctx, sc, id, in)
				return e
			case "freezeTemplate":
				id, e := uuid.Parse(c.Param("id"))
				if e != nil {
					return identity.ErrInput
				}
				output, e = service.FreezeTemplate(ctx, sc, id)
				return e
			case "unfreezeTemplate":
				id, e := uuid.Parse(c.Param("id"))
				if e != nil {
					return identity.ErrInput
				}
				output, e = service.UnfreezeTemplate(ctx, sc, id)
				return e
			case "archiveTemplate":
				id, e := uuid.Parse(c.Param("id"))
				if e != nil {
					return identity.ErrInput
				}
				return service.ArchiveTemplate(ctx, sc, id)
			}
			return identity.ErrInput
		})
		switch {
		case err == nil:
			if c.Request.Method == http.MethodDelete {
				c.Status(http.StatusNoContent)
			} else {
				c.JSON(http.StatusOK, output)
			}
		case errors.Is(err, identity.ErrInput), errors.Is(err, catalog.ErrInvalid):
			fail(c, 400, "INVALID_ARGUMENT", "商品或模板参数无效", "correct")
		case errors.Is(err, identity.ErrDenied):
			fail(c, 403, "FORBIDDEN", "没有商品或模板操作权限", "contact_admin")
		case errors.Is(err, catalog.ErrMissing), errors.Is(err, pgx.ErrNoRows):
			fail(c, 404, "NOT_FOUND", "商品或模板不存在", "refresh")
		case errors.Is(err, catalog.ErrConflict):
			fail(c, 409, "CATALOG_CONFLICT", "商品或模板状态冲突", "refresh")
		case errors.Is(err, identity.ErrCredential):
			fail(c, 401, "SESSION_EXPIRED", "会话无效或已过期", "refresh")
		default:
			fail(c, 503, "CATALOG_UNAVAILABLE", "商品库服务暂不可用", "wait")
		}
	}
}

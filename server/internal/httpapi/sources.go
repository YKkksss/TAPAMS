package httpapi

import (
	"context"
	"errors"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"

	"tapams/server/internal/creative"
	"tapams/server/internal/identity"
	"tapams/server/internal/sourcing"
)

func registerSources(r *gin.Engine, service *identity.Service) {
	group := r.Group("/api/v1/sources")
	group.GET("", sourceHandler(service, "listSources"))
	group.GET("/manual", sourceHandler(service, "listManual"))
	group.POST("/manual", sourceHandler(service, "addManual"))
	group.POST("/manual/remove", sourceHandler(service, "removeManual"))
	group.POST("/manual/extract", sourceHandler(service, "extractManual"))
	group.GET("/:id", sourceHandler(service, "getSource"))
	group.POST("/upload", sourceHandler(service, "createSource"))
	group.POST("/classify", sourceHandler(service, "correctSources"))
	group.POST("/confirm", sourceHandler(service, "confirmSources"))
	group.POST("/extract-ai", sourceHandler(service, "extractAI"))
}

func sourceHandler(service *identity.Service, op string) gin.HandlerFunc {
	return func(c *gin.Context) {
		ctx, cancel := context.WithTimeout(c.Request.Context(), 8*time.Second)
		defer cancel()
		_, token, _ := strings.Cut(c.GetHeader("Authorization"), " ")
		var data any
		permission := op
		switch op {
		case "listManual":
			permission = "listSources"
		case "addManual", "removeManual":
			permission = "createSource"
		case "extractAI", "extractManual":
			permission = "confirmSources"
		}
		err := service.Authorized(ctx, token, c.Writer.Header().Get("X-Request-ID"), permission, func(sc *identity.Scope) error {
			var err error
			switch op {
			case "listManual":
				page, e := strconv.Atoi(c.DefaultQuery("page", "1"))
				limit, le := strconv.Atoi(c.DefaultQuery("limit", "20"))
				if e != nil || le != nil {
					return identity.ErrInput
				}
				data, err = sourcing.ListManual(ctx, sc, page, limit)
			case "addManual", "removeManual", "extractManual":
				var in sourcing.ManualRequest
				if decodeAssetJSON(c, &in) != nil {
					return identity.ErrInput
				}
				data, err = sourcing.ChangeManual(ctx, sc, op, in)
			case "listSources":
				limit, e := strconv.ParseInt(c.DefaultQuery("limit", "40"), 10, 32)
				if e != nil {
					return identity.ErrInput
				}
				data, err = sourcing.Find(ctx, sc, sourcing.Filter{Category: c.Query("category"), Hash: c.Query("sha256"), Cursor: c.Query("cursor"), Batch: c.Query("batch_id"), Day: c.Query("day"), Limit: int32(limit)})
			case "getSource":
				id, e := uuid.Parse(c.Param("id"))
				if e != nil || id == uuid.Nil {
					return identity.ErrInput
				}
				page, e := sourcing.Find(ctx, sc, sourcing.Filter{Target: id, Limit: 1})
				if e != nil {
					return e
				}
				data = page.Items[0]
			case "createSource":
				var in sourcing.Upload
				if decodeAssetJSON(c, &in) != nil {
					return identity.ErrInput
				}
				data, err = sourcing.Create(ctx, sc, in)
			case "correctSources":
				var in sourcing.Correction
				if decodeAssetJSON(c, &in) != nil {
					return identity.ErrInput
				}
				data, err = sourcing.Correct(ctx, sc, in)
			case "confirmSources":
				var in sourcing.Confirmation
				if decodeAssetJSON(c, &in) != nil {
					return identity.ErrInput
				}
				data, err = sourcing.Confirm(ctx, sc, in)
			case "extractAI":
				var in sourcing.Ref
				if decodeAssetJSON(c, &in) != nil {
					return identity.ErrInput
				}
				id, e := sourcing.ExtractAI(ctx, sc, in)
				if e == nil {
					data = gin.H{"id": id}
				}
				err = e
			}
			return err
		})
		switch {
		case err == nil:
			c.JSON(200, data)
		case errors.Is(err, identity.ErrInput):
			fail(c, 400, "INVALID_ARGUMENT", "请检查分类、配对及数量", "correct")
		case errors.Is(err, identity.ErrCredential):
			fail(c, 401, "SESSION_EXPIRED", "会话已过期", "refresh")
		case errors.Is(err, identity.ErrDenied):
			fail(c, 403, "FORBIDDEN", "没有操作权限", "contact_admin")
		case errors.Is(err, sourcing.ErrMissing):
			fail(c, 404, "NOT_FOUND", "素材不存在", "correct")
		case errors.Is(err, sourcing.ErrConflict):
			fail(c, 409, "SOURCE_CONFLICT", "素材已变更或未完成核验", "refresh")
		case errors.Is(err, creative.ErrExtractionInProgress):
			fail(c, 409, "EXTRACTION_IN_PROGRESS", "当前商品已有抠图任务进行中，请等本次任务结束后再进行抠图操作。", "wait")
		case errors.Is(err, creative.ErrExtractionAlreadySucceeded):
			fail(c, 409, "EXTRACTION_ALREADY_SUCCEEDED", "所选图片中有已成功提取的图片，是否确认再次提取？", "confirm")
		default:
			fail(c, 503, "UPSTREAM_UNAVAILABLE", "服务暂不可用", "wait")
		}
	}
}

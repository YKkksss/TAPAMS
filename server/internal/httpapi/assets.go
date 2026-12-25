package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"

	"tapams/server/internal/assets"
	"tapams/server/internal/identity"
)

func registerAssets(r *gin.Engine, identityService *identity.Service, assetService *assets.Service) {
	group := r.Group("/api/v1/assets")
	group.POST("/uploads", assetHandler(identityService, assetService, "upload"))
	group.POST("/:id/complete", assetHandler(identityService, assetService, "complete"))
	group.GET("/:id", assetHandler(identityService, assetService, "get"))
	group.POST("/:id/download", assetHandler(identityService, assetService, "download"))
}

func assetHandler(identityService *identity.Service, assetService *assets.Service, op string) gin.HandlerFunc {
	return func(c *gin.Context) {
		ctx, cancel := context.WithTimeout(c.Request.Context(), 30*time.Second)
		defer cancel()
		scheme, token, ok := strings.Cut(c.GetHeader("Authorization"), " ")
		if !ok || !strings.EqualFold(scheme, "Bearer") || token == "" || len(c.Request.Header.Values("Authorization")) != 1 {
			fail(c, http.StatusUnauthorized, "SESSION_EXPIRED", "会话无效或已过期", "refresh")
			return
		}
		requestID := c.Writer.Header().Get("X-Request-ID")
		result, err := invokeAsset(ctx, c, identityService, assetService, op, token, requestID)
		if err == nil {
			if result.status == http.StatusNoContent {
				c.Status(result.status)
			} else {
				c.JSON(result.status, result.body)
			}
			return
		}
		switch {
		case errors.Is(err, identity.ErrInput), errors.Is(err, assets.ErrInput):
			fail(c, 400, "INVALID_ARGUMENT", "请求参数无效", "correct")
		case errors.Is(err, identity.ErrDenied):
			fail(c, 403, "FORBIDDEN", "没有操作权限", "contact_admin")
		case errors.Is(err, assets.ErrNotFound):
			fail(c, 404, "NOT_FOUND", "文件不存在", "correct")
		case errors.Is(err, assets.ErrNotReady):
			fail(c, 409, "ASSET_NOT_READY", "文件尚未完成核验", "complete")
		case errors.Is(err, assets.ErrConflict):
			fail(c, 409, "IDEMPOTENCY_CONFLICT", "请求键与原操作内容不符", "correct")
		case errors.Is(err, assets.ErrIntegrity):
			fail(c, 422, "ASSET_INTEGRITY_FAILED", "文件完整性核验失败", "reupload")
		case errors.Is(err, assets.ErrUnsupportedFormat):
		fail(c, 422, "UNSUPPORTED_IMAGE_FORMAT", "图片格式不支持；桌面端支持 JPEG、PNG、WebP、AVIF、GIF、BMP、TIFF、SVG、HEIC、HEIF，并会在上传前统一转换", "reupload")
		case errors.Is(err, assets.ErrInvalidImage):
			fail(c, 422, "INVALID_IMAGE", "图片文件损坏或无法解码", "reupload")
		case errors.Is(err, assets.ErrImageDimensions):
			fail(c, 422, "IMAGE_DIMENSIONS_INVALID", "图片尺寸无效或像素数超过 3200 万", "reupload")
		case errors.Is(err, identity.ErrCredential):
			fail(c, 401, "SESSION_EXPIRED", "会话无效或已过期", "refresh")
		default:
			fail(c, 503, "UPSTREAM_UNAVAILABLE", "服务暂不可用", "wait")
		}
	}
}

type assetResult struct {
	body   any
	status int
}

func invokeAsset(ctx context.Context, c *gin.Context, identityService *identity.Service, assetService *assets.Service, op, token, requestID string) (assetResult, error) {
	if op != "upload" && (c.Request.ContentLength != 0 || len(c.Request.TransferEncoding) > 0) {
		return assetResult{}, identity.ErrInput
	}
	var upload assets.UploadRequest
	if op == "upload" {
		if len(c.Request.Header.Values("Idempotency-Key")) != 1 {
			return assetResult{}, assets.ErrInput
		}
		if err := decodeAssetJSON(c, &upload); err != nil {
			return assetResult{}, err
		}
	}
	id, err := uuid.Parse(c.Param("id"))
	if op != "upload" && (err != nil || id == uuid.Nil) {
		return assetResult{}, identity.ErrInput
	}
	var output assetResult
	err = identityService.Authorized(ctx, token, requestID, map[string]string{"upload": "assetUpload", "complete": "assetComplete", "get": "assetRead", "download": "assetDownload"}[op], func(sc *identity.Scope) error {
		switch op {
		case "upload":
			key := c.GetHeader("Idempotency-Key")
			value, e := assetService.Upload(ctx, sc, upload, key)
			output = assetResult{body: value, status: http.StatusCreated}
			return e
		case "complete":
			value, e := assetService.Complete(ctx, sc, id)
			output = assetResult{body: value, status: http.StatusOK}
			return e
		case "get":
			value, e := assetService.Get(ctx, sc, id)
			output = assetResult{body: value, status: http.StatusOK}
			return e
		default:
			url, expires, e := assetService.Download(ctx, sc, id)
			output = assetResult{body: gin.H{"asset_id": id, "download_url": url, "expires_at": expires}, status: http.StatusOK}
			return e
		}
	})
	return output, err
}

func decodeAssetJSON(c *gin.Context, dst any) error {
	return decodeLimitedJSON(c, dst, 16384)
}

func decodeLimitedJSON(c *gin.Context, dst interface{}, limit int64) error {
	media, _, err := mime.ParseMediaType(c.GetHeader("Content-Type"))
	if err != nil || media != "application/json" {
		return identity.ErrInput
	}
	d := json.NewDecoder(http.MaxBytesReader(c.Writer, c.Request.Body, limit))
	d.DisallowUnknownFields()
	if err := d.Decode(dst); err != nil {
		return identity.ErrInput
	}
	if err := d.Decode(new(any)); !errors.Is(err, io.EOF) {
		return identity.ErrInput
	}
	return nil
}

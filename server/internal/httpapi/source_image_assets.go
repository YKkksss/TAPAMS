package httpapi
import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"tapams/server/internal/assets"
	"tapams/server/internal/identity"
)

// registerSourceImageAssets 注册选品图片的懒物化接口。
// 该接口只读商品记录，并把图片登记为当前组织的私有资产，不会修改 EchoTik 或妙手数据。
func registerSourceImageAssets(r *gin.Engine, service *identity.Service, assetService *assets.Service) {
	if assetService == nil {
		return
	}
	r.GET("/api/v1/source-image-assets/:source/:id/:index", sourceImageAssetHandler(service, assetService))
}

func sourceImageAssetHandler(service *identity.Service, assetService *assets.Service) gin.HandlerFunc {
	return func(c *gin.Context) {
		// 选品图片可能需要从第三方 CDN 首次下载并写入对象存储，给图片链路完整 60 秒。
		ctx, cancel := context.WithTimeout(c.Request.Context(), 60*time.Second)
		defer cancel()
		raw, _ := strings.CutPrefix(c.GetHeader("Authorization"), "Bearer ")
		index, err := strconv.Atoi(c.Param("index"))
		if err != nil || index < 0 || index > 100 {
			fail(c, http.StatusBadRequest, "INVALID_ARGUMENT", "图片序号无效", "correct")
			return
		}
		itemID, err := uuid.Parse(c.Param("id"))
		if err != nil || itemID == uuid.Nil {
			fail(c, http.StatusBadRequest, "INVALID_ARGUMENT", "商品记录无效", "correct")
			return
		}
		var output assets.Asset
		err = service.Authorized(ctx, raw, c.Writer.Header().Get("X-Request-ID"), sourceImagePermission(c.Param("source")), func(sc *identity.Scope) error {
			value, e := sourceImageValue(ctx, sc, strings.ToLower(strings.TrimSpace(c.Param("source"))), itemID, index)
			if e != nil {
				return e
			}
			if strings.HasPrefix(value, "org/"+sc.OrganizationID().String()+"/") {
				output, e = assetService.MaterializeObject(ctx, sc, value)
			} else {
				output, e = assetService.MaterializeRemoteImage(ctx, sc, value)
				if e != nil && strings.EqualFold(strings.TrimSpace(c.Param("source")), "echotik") {
					// 旧记录可能仍保存 EchoTik 的过期签名 URL；刷新商品详情后迁移整组图片。
					output, e = refreshEchoTikImage(ctx, sc, assetService, itemID, index)
				}
			}
			return e
		})
		switch {
		case err == nil:
			c.JSON(http.StatusOK, gin.H{"asset_id": output.ID.String(), "mime_type": output.MimeType, "width_px": output.WidthPx, "height_px": output.HeightPx})
		case errors.Is(err, identity.ErrInput), errors.Is(err, ErrSourceImageMissing):
			fail(c, http.StatusBadRequest, "INVALID_ARGUMENT", "商品图片不存在或序号无效", "correct")
		case errors.Is(err, identity.ErrDenied):
			fail(c, http.StatusForbidden, "FORBIDDEN", "没有读取选品图片的权限", "contact_admin")
		case errors.Is(err, identity.ErrCredential):
			fail(c, http.StatusUnauthorized, "SESSION_EXPIRED", "会话已过期", "refresh")
		case errors.Is(err, pgx.ErrNoRows):
			fail(c, http.StatusNotFound, "NOT_FOUND", "选品记录不存在", "correct")
		case errors.Is(err, assets.ErrUnsupportedFormat), errors.Is(err, assets.ErrInvalidImage):
			fail(c, http.StatusUnprocessableEntity, "IMAGE_UNSUPPORTED", "该图片格式暂不支持预览", "correct")
		default:
			fail(c, http.StatusServiceUnavailable, "UPSTREAM_UNAVAILABLE", "图片资产暂时无法读取，请稍后重试", "wait")
		}
	}
}

func refreshEchoTikImage(ctx context.Context, sc *identity.Scope, assetService *assets.Service, itemID uuid.UUID, index int) (assets.Asset, error) {
	row, err := sc.Queries().GetEchoTikItem(ctx, pgtype.UUID{Bytes: sc.OrganizationID(), Valid: true}, pgtype.UUID{Bytes: itemID, Valid: true})
	if err != nil {
		return assets.Asset{}, err
	}
	vault, err := newCredentialVault(os.Getenv("TAPAMS_CREDENTIAL_KEY"))
	if err != nil {
		return assets.Asset{}, err
	}
	credentials, err := loadEchoTikCredentialsFromQueries(ctx, sc.Queries(), pgtype.UUID{Bytes: sc.OrganizationID(), Valid: true}, vault)
	if err != nil {
		return assets.Asset{}, err
	}
	detail, err := fetchEchoTikDetail(ctx, credentials, row.ExternalProductID)
	if err != nil {
		return assets.Asset{}, err
	}
	images, err := downloadEchoTikCovers(ctx, credentials, assetService, sc.OrganizationID(), extractEchoTikImages(detail))
	if err != nil || index >= len(images) {
		if err != nil {
			return assets.Asset{}, err
		}
		return assets.Asset{}, ErrSourceImageMissing
	}
	encoded, err := json.Marshal(images)
	if err != nil {
		return assets.Asset{}, err
	}
	if err := sc.Queries().UpdateEchoTikItemImages(ctx, pgtype.UUID{Bytes: sc.OrganizationID(), Valid: true}, itemIDPG(itemID), encoded); err != nil {
		return assets.Asset{}, err
	}
	return assetService.MaterializeObject(ctx, sc, images[index])
}

func itemIDPG(id uuid.UUID) pgtype.UUID { return pgtype.UUID{Bytes: id, Valid: true} }

var ErrSourceImageMissing = errors.New("选品图片不存在")

func sourceImagePermission(source string) string {
	if strings.EqualFold(source, "temu") {
		return "listTemuItems"
	}
	return "listEchoTikItems"
}

func sourceImageValue(ctx context.Context, sc *identity.Scope, source string, itemID uuid.UUID, index int) (string, error) {
	if source != "echotik" && source != "temu" {
		return "", identity.ErrInput
	}
	var raw []byte
	objectPrefix := "org/" + sc.OrganizationID().String() + "/"
	if source == "echotik" {
		row, err := sc.Queries().GetEchoTikItem(ctx, pgtype.UUID{Bytes: sc.OrganizationID(), Valid: true}, pgtype.UUID{Bytes: itemID, Valid: true})
		if err != nil {
			return "", err
		}
		raw = row.ImageURLs
	} else {
		row, err := sc.Queries().GetTemuItem(ctx, pgtype.UUID{Bytes: sc.OrganizationID(), Valid: true}, pgtype.UUID{Bytes: itemID, Valid: true})
		if err != nil {
			return "", err
		}
		raw = row.ImageURLs
	}
	var images []string
	if err := json.Unmarshal(raw, &images); err != nil || index >= len(images) || strings.TrimSpace(images[index]) == "" {
		return "", ErrSourceImageMissing
	}
	value := strings.TrimSpace(images[index])
	if objectPrefix != "" && strings.HasPrefix(value, objectPrefix) {
		return value, nil
	}
	if !strings.HasPrefix(value, "https://") {
		return "", ErrSourceImageMissing
	}
	return value, nil
}

package httpapi

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
	"tapams/server/internal/identity"
)

const defaultCollectionRetentionDays int32 = 30

type collectionSettingsView struct {
	EchoTikRetentionDays int32  `json:"echotik_retention_days"`
	TemuRetentionDays    int32  `json:"temu_retention_days"`
	UpdatedAt            string `json:"updated_at,omitempty"`
}

func defaultCollectionSettingsView() collectionSettingsView {
	return collectionSettingsView{
		EchoTikRetentionDays: defaultCollectionRetentionDays,
		TemuRetentionDays:    defaultCollectionRetentionDays,
	}
}

func registerCollectionSettings(r *gin.Engine, service *identity.Service) {
	r.GET("/api/v1/collection-settings", func(c *gin.Context) {
		ctx, cancel := context.WithTimeout(c.Request.Context(), 8*time.Second)
		defer cancel()
		token := strings.TrimSpace(strings.TrimPrefix(c.GetHeader("Authorization"), "Bearer "))
		output := defaultCollectionSettingsView()
		err := service.Authorized(ctx, token, c.Writer.Header().Get("X-Request-ID"), "getIntegrationSettings", func(sc *identity.Scope) error {
			row, err := sc.Queries().GetCollectionSettings(ctx, pgUUID(sc.OrganizationID()))
			if errors.Is(err, pgx.ErrNoRows) {
				return nil
			}
			if err != nil {
				return err
			}
			output = collectionSettingsView{
				EchoTikRetentionDays: row.EchoTikRetentionDays,
				TemuRetentionDays:    row.TemuRetentionDays,
			}
			if row.UpdatedAt.Valid {
				output.UpdatedAt = row.UpdatedAt.Time.UTC().Format(time.RFC3339)
			}
			return nil
		})
		if err != nil {
			handleCollectionSettingsError(c, err)
			return
		}
		c.JSON(http.StatusOK, output)
	})

	r.PUT("/api/v1/collection-settings", func(c *gin.Context) {
		ctx, cancel := context.WithTimeout(c.Request.Context(), 8*time.Second)
		defer cancel()
		token := strings.TrimSpace(strings.TrimPrefix(c.GetHeader("Authorization"), "Bearer "))
		var body collectionSettingsView
		if c.Request.ContentLength > 8*1024 || c.ShouldBindJSON(&body) != nil || !validCollectionRetentionDays(body.EchoTikRetentionDays) || !validCollectionRetentionDays(body.TemuRetentionDays) {
			fail(c, http.StatusBadRequest, "INVALID_ARGUMENT", "采集商品留存天数必须是 1 到 3650 之间的整数", "correct")
			return
		}
		var output collectionSettingsView
		err := service.Authorized(ctx, token, c.Writer.Header().Get("X-Request-ID"), "saveIntegrationSettings", func(sc *identity.Scope) error {
			row, err := sc.Queries().UpsertCollectionSettings(ctx, pgUUID(sc.OrganizationID()), body.EchoTikRetentionDays, body.TemuRetentionDays)
			if err != nil {
				return err
			}
			output = collectionSettingsView{
				EchoTikRetentionDays: row.EchoTikRetentionDays,
				TemuRetentionDays:    row.TemuRetentionDays,
			}
			if row.UpdatedAt.Valid {
				output.UpdatedAt = row.UpdatedAt.Time.UTC().Format(time.RFC3339)
			}
			return sc.Audit(ctx, "saveCollectionSettings", "organization", sc.OrganizationID(), []byte(`{"fields":["echotik_retention_days","temu_retention_days"]}`))
		})
		if err != nil {
			handleCollectionSettingsError(c, err)
			return
		}
		c.JSON(http.StatusOK, output)
	})
}

func validCollectionRetentionDays(value int32) bool {
	return value >= 1 && value <= 3650
}

func handleCollectionSettingsError(c *gin.Context, err error) {
	switch {
	case errors.Is(err, identity.ErrCredential):
		fail(c, http.StatusUnauthorized, "SESSION_EXPIRED", "请先登录或重新登录", "reauthenticate")
	case errors.Is(err, identity.ErrDenied):
		fail(c, http.StatusForbidden, "FORBIDDEN", "没有修改采集设置的权限", "contact_admin")
	case errors.Is(err, identity.ErrInput):
		fail(c, http.StatusBadRequest, "INVALID_ARGUMENT", "采集商品留存天数无效", "correct")
	default:
		fail(c, http.StatusServiceUnavailable, "UPSTREAM_UNAVAILABLE", "采集设置暂不可用", "wait")
	}
}

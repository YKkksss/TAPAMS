package httpapi
import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
	"tapams/server/internal/creative"
	"tapams/server/internal/identity"
)

type creativePromptView struct {
	CutoutPrompt    string `json:"cutout_prompt"`
	VariationPrompt string `json:"variation_prompt"`
	UpdatedAt       string `json:"updated_at,omitempty"`
}
func defaultCreativePromptView() creativePromptView {
	return creativePromptView{CutoutPrompt: creative.DefaultExtractionPromptForSettings(), VariationPrompt: creative.DefaultVariationPromptForSettings()}
}

func registerCreativePrompts(r *gin.Engine, service *identity.Service) {
	r.GET("/api/v1/creative-prompts", func(c *gin.Context) {
		ctx, cancel := context.WithTimeout(c.Request.Context(), 8*time.Second)
		defer cancel()
		token := strings.TrimSpace(strings.TrimPrefix(c.GetHeader("Authorization"), "Bearer "))
		var output creativePromptView
		err := service.Authorized(ctx, token, c.Writer.Header().Get("X-Request-ID"), "getIntegrationSettings", func(sc *identity.Scope) error {
			row, e := sc.Queries().GetCreativePromptSettings(ctx, pgUUID(sc.OrganizationID()))
			if errors.Is(e, pgx.ErrNoRows) {
				output = defaultCreativePromptView()
				return nil
			}
			if e != nil {
				return e
			}
			output = creativePromptView{CutoutPrompt: row.CutoutPrompt, VariationPrompt: row.VariationPrompt}
			if row.UpdatedAt.Valid {
				output.UpdatedAt = row.UpdatedAt.Time.UTC().Format(time.RFC3339)
			}
			return nil
		})
		if err != nil {
			handleCreativePromptError(c, err)
			return
		}
		c.JSON(http.StatusOK, output)
	})
	r.PUT("/api/v1/creative-prompts", func(c *gin.Context) {
		ctx, cancel := context.WithTimeout(c.Request.Context(), 8*time.Second)
		defer cancel()
		token := strings.TrimSpace(strings.TrimPrefix(c.GetHeader("Authorization"), "Bearer "))
		var body creativePromptView
		if c.Request.ContentLength > 32*1024 || c.ShouldBindJSON(&body) != nil || validCreativePrompts(body) != nil {
			fail(c, http.StatusBadRequest, "INVALID_ARGUMENT", "提示词不能为空且长度不能超过 6000 个字符", "correct")
			return
		}
		var output creativePromptView
		err := service.Authorized(ctx, token, c.Writer.Header().Get("X-Request-ID"), "saveIntegrationSettings", func(sc *identity.Scope) error {
			row, e := sc.Queries().UpsertCreativePromptSettings(ctx, pgUUID(sc.OrganizationID()), strings.TrimSpace(body.CutoutPrompt), strings.TrimSpace(body.VariationPrompt))
			if e != nil {
				return e
			}
			output = creativePromptView{CutoutPrompt: row.CutoutPrompt, VariationPrompt: row.VariationPrompt}
			if row.UpdatedAt.Valid {
				output.UpdatedAt = row.UpdatedAt.Time.UTC().Format(time.RFC3339)
			}
			return sc.Audit(ctx, "saveCreativePrompts", "organization", sc.OrganizationID(), []byte(`{"fields":["cutout_prompt","variation_prompt"]}`))
		})
		if err != nil {
			handleCreativePromptError(c, err)
			return
		}
		c.JSON(http.StatusOK, output)
	})
}

func validCreativePrompts(value creativePromptView) error {
	if strings.TrimSpace(value.CutoutPrompt) == "" || strings.TrimSpace(value.VariationPrompt) == "" || len(value.CutoutPrompt) > 6000 || len(value.VariationPrompt) > 6000 || strings.ContainsAny(value.CutoutPrompt, "\x00") || strings.ContainsAny(value.VariationPrompt, "\x00") {
		return identity.ErrInput
	}
	return nil
}

func handleCreativePromptError(c *gin.Context, err error) {
	switch {
	case errors.Is(err, identity.ErrCredential):
		fail(c, http.StatusUnauthorized, "SESSION_EXPIRED", "请先登录或重新登录", "reauthenticate")
	case errors.Is(err, identity.ErrDenied):
		fail(c, http.StatusForbidden, "FORBIDDEN", "没有修改提示词的权限", "contact_admin")
	case errors.Is(err, identity.ErrInput):
		fail(c, http.StatusBadRequest, "INVALID_ARGUMENT", "提示词不能为空且长度不能超过 6000 个字符", "correct")
	default:
		fail(c, http.StatusServiceUnavailable, "UPSTREAM_UNAVAILABLE", "提示词设置暂不可用", "wait")
	}
}

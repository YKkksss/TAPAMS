package httpapi

import (
	"context"
	"errors"
	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"os"
	"strings"
	"tapams/server/internal/creative"
	"tapams/server/internal/db"
	"tapams/server/internal/identity"
	"time"
)

func StudioCredential(ctx context.Context, q *db.Queries, org uuid.UUID) string {
	vault, e := newCredentialVault(os.Getenv("TAPAMS_CREDENTIAL_KEY"))
	if e != nil {
		return ""
	}
	rows, e := q.ListIntegrationCredentials(ctx, pgUUID(org))
	if e != nil {
		return ""
	}
	for _, row := range rows {
		if row.Provider == "image_generation" && row.State == "active" {
			fields, e := vault.open(row.CredentialCiphertext)
			if e == nil {
				return strings.TrimSpace(fields["api_key"])
			}
		}
	}
	return ""
}
func StudioProvider(ctx context.Context, q *db.Queries, org uuid.UUID) *creative.Suanzhou {
	p := &creative.Suanzhou{
		Key:            StudioCredential(ctx, q, org),
		BaseURL:        strings.TrimSpace(os.Getenv("SUANZHOU_IMAGE_BASE_URL")),
		ResponseFormat: strings.TrimSpace(os.Getenv("SUANZHOU_IMAGE_RESPONSE_FORMAT")),
	}
	if vault, err := newCredentialVault(os.Getenv("TAPAMS_CREDENTIAL_KEY")); err == nil {
		p.Seal, p.Open = vault.seal, vault.open
	}
	return p
}
func registerCreative(r *gin.Engine, service *identity.Service) {
	group := r.Group("/api/v1/generations")
	handler := func(op string) gin.HandlerFunc {
		return func(c *gin.Context) {
			ctx, cancel := context.WithTimeout(c.Request.Context(), 15*time.Second)
			defer cancel()
			_, token, _ := strings.Cut(c.GetHeader("Authorization"), " ")
			id := uuid.Nil
			if raw := c.Param("id"); raw != "" {
				var err error
				id, err = uuid.Parse(raw)
				if err != nil || id == uuid.Nil {
					fail(c, 400, "INVALID_ARGUMENT", "批次无效", "correct")
					return
				}
			}
			permission := "confirmSources"
			if op == "read" {
				permission = "listSources"
			}
			var result interface{}
			err := service.Authorized(ctx, token, c.Writer.Header().Get("X-Request-ID"), permission, func(sc *identity.Scope) error {
				org, q := sc.OrganizationID(), sc.Queries()
				switch op {
				case "create":
					var in creative.Settings
					if decodeAssetJSON(c, &in) != nil {
						return creative.Invalid
					}
					if StudioCredential(ctx, q, org) == "" {
						return creative.Invalid
					}
					saved, err := creative.Create(ctx, sc, in)
					result = gin.H{"id": saved}
					return err
				case "read":
					before := time.Now().Add(time.Minute)
					if raw := c.Query("before"); raw != "" {
						var e error
						before, e = time.Parse(time.RFC3339Nano, raw)
						if e != nil {
							return creative.Invalid
						}
					}
					rows, e := q.CreativeHistory(ctx, org, id, before)
					if e != nil {
						return e
					}
					if id != uuid.Nil {
						if len(rows) == 0 {
							return pgx.ErrNoRows
						}
						result = rows[0]
					} else {
						result = rows
					}
					return nil
				case "recheck":
					if err := q.RecheckCreative(ctx, org, id); err != nil {
						return err
					}
				case "adopt":
					var in struct {
						Steps []uuid.UUID `json:"steps"`
					}
					if decodeAssetJSON(c, &in) != nil || len(in.Steps) == 0 || len(in.Steps) > 200 {
						return creative.Invalid
					}
					for _, step := range in.Steps {
						if _, err := q.AdoptCreative(ctx, org, sc.Account().Member, id, step); err != nil {
							return err
						}
					}
				default:
					var step uuid.UUID
					if op == "retry" && c.Request.ContentLength != 0 {
						var body struct {
							Step *uuid.UUID `json:"step_id"`
						}
						if decodeAssetJSON(c, &body) != nil {
							return creative.Invalid
						}
						if body.Step == nil || *body.Step == uuid.Nil {
							return creative.Invalid
						}
						step = *body.Step
					}
					if err := q.CreativeControl(ctx, org, id, op == "retry", step); err != nil {
						return err
					}
					if err := creative.Refresh(ctx, q, org, id); err != nil {
						return err
					}
				}
				result = gin.H{"id": id}
				return sc.Audit(ctx, "generation."+op, "batch", id, []byte("{}"))
			})
			switch {
			case err == nil:
				c.JSON(200, result)
			case errors.Is(err, identity.ErrCredential):
				fail(c, 401, "SESSION_EXPIRED", "会话失效", "refresh")
			case errors.Is(err, identity.ErrDenied):
				fail(c, 403, "FORBIDDEN", "没有创作权限", "contact_admin")
			case errors.Is(err, creative.Invalid):
				fail(c, 400, "INVALID_ARGUMENT", "请检查模型、数量和参考图", "correct")
			case errors.Is(err, pgx.ErrNoRows):
				fail(c, 409, "GENERATION_CONFLICT", "任务状态已变化", "refresh")
			default:
				fail(c, 503, "UPSTREAM_UNAVAILABLE", "创作暂不可用", "wait")
			}
		}
	}
	group.GET("", handler("read"))
	group.GET("/:id", handler("read"))
	group.POST("", handler("create"))
	for _, op := range []string{"adopt", "retry", "cancel", "recheck"} {
		group.POST("/:id/"+op, handler(op))
	}
}

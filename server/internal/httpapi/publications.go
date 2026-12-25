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

	"tapams/server/internal/assets"
	"tapams/server/internal/db"
	"tapams/server/internal/identity"
)

type publicationMatrixInput struct {
	DraftID string   `json:"draft_id"`
	ShopIDs []string `json:"shop_ids"`
}

type publicationRetryInput struct {
	Version int64  `json:"version"`
	Reason  string `json:"reason"`
}

func registerPublications(r *gin.Engine, service *identity.Service, assetServices ...*assets.Service) {
	var assetService *assets.Service
	if len(assetServices) > 0 {
		assetService = assetServices[0]
	}
	registerCollectBoxRoutes(r, service, assetService)
	r.GET("/api/v1/publications", func(c *gin.Context) {
		ctx, cancel := context.WithTimeout(c.Request.Context(), 15*time.Second)
		defer cancel()
		_, token, _ := strings.Cut(c.GetHeader("Authorization"), " ")
		state := strings.TrimSpace(c.Query("state"))
		if len(state) > 32 || strings.ContainsAny(state, "\r\n") {
			fail(c, http.StatusBadRequest, "INVALID_ARGUMENT", "任务状态无效", "correct")
			return
		}
		var result map[string]any
		err := service.Authorized(ctx, token, c.Writer.Header().Get("X-Request-ID"), "listCatalog", func(sc *identity.Scope) error {
			rows, err := sc.Queries().ListPublications(ctx, sc.OrganizationID(), state)
			if err != nil {
				return err
			}
			result = map[string]any{"items": publicationMaps(rows)}
			return nil
		})
		writePublicationError(c, err, result)
	})

	r.GET("/api/v1/publications/:id", func(c *gin.Context) {
		ctx, cancel := context.WithTimeout(c.Request.Context(), 15*time.Second)
		defer cancel()
		id, err := uuid.Parse(c.Param("id"))
		if err != nil || id == uuid.Nil {
			fail(c, http.StatusBadRequest, "INVALID_ARGUMENT", "发布任务编号无效", "correct")
			return
		}
		_, token, _ := strings.Cut(c.GetHeader("Authorization"), " ")
		var result map[string]any
		err = service.Authorized(ctx, token, c.Writer.Header().Get("X-Request-ID"), "listCatalog", func(sc *identity.Scope) error {
			row, err := sc.Queries().GetPublication(ctx, sc.OrganizationID(), id)
			if err != nil {
				return err
			}
			result = publicationMap(row)
			return nil
		})
		writePublicationError(c, err, result)
	})

	r.GET("/api/v1/publications/:id/history", func(c *gin.Context) {
		ctx, cancel := context.WithTimeout(c.Request.Context(), 15*time.Second)
		defer cancel()
		id, err := uuid.Parse(c.Param("id"))
		if err != nil || id == uuid.Nil {
			fail(c, http.StatusBadRequest, "INVALID_ARGUMENT", "发布任务编号无效", "correct")
			return
		}
		_, token, _ := strings.Cut(c.GetHeader("Authorization"), " ")
		var result map[string]any
		err = service.Authorized(ctx, token, c.Writer.Header().Get("X-Request-ID"), "listCatalog", func(sc *identity.Scope) error {
			history, historyErr := sc.Queries().GetPublicationHistory(ctx, sc.OrganizationID(), id)
			if historyErr != nil {
				return historyErr
			}
			result = publicationHistoryMap(history)
			return nil
		})
		writePublicationError(c, err, result)
	})

	// 与 OpenAPI 中的分页资源保持一致：尝试和回执分别可独立读取。
	r.GET("/api/v1/publications/:id/attempts", func(c *gin.Context) {
		ctx, cancel := context.WithTimeout(c.Request.Context(), 15*time.Second)
		defer cancel()
		id, err := uuid.Parse(c.Param("id"))
		if err != nil || id == uuid.Nil {
			fail(c, http.StatusBadRequest, "INVALID_ARGUMENT", "发布任务编号无效", "correct")
			return
		}
		_, token, _ := strings.Cut(c.GetHeader("Authorization"), " ")
		var result map[string]any
		err = service.Authorized(ctx, token, c.Writer.Header().Get("X-Request-ID"), "listCatalog", func(sc *identity.Scope) error {
			history, historyErr := sc.Queries().GetPublicationHistory(ctx, sc.OrganizationID(), id)
			if historyErr != nil {
				return historyErr
			}
			items := make([]map[string]any, 0, len(history.Attempts))
			for _, item := range history.Attempts {
				items = append(items, map[string]any{"id": item.ID, "publication_id": id, "attempt_no": item.AttemptNo, "channel": item.Channel, "state": item.State, "payload_hash": item.PayloadHash, "provider_task_id": item.ProviderTaskID, "created_at": item.RequestedAt})
			}
			result = map[string]any{"items": items}
			return nil
		})
		writePublicationError(c, err, result)
	})

	r.GET("/api/v1/publication-attempts/:id/receipts", func(c *gin.Context) {
		ctx, cancel := context.WithTimeout(c.Request.Context(), 15*time.Second)
		defer cancel()
		id, err := uuid.Parse(c.Param("id"))
		if err != nil || id == uuid.Nil {
			fail(c, http.StatusBadRequest, "INVALID_ARGUMENT", "发布尝试编号无效", "correct")
			return
		}
		_, token, _ := strings.Cut(c.GetHeader("Authorization"), " ")
		var result map[string]any
		err = service.Authorized(ctx, token, c.Writer.Header().Get("X-Request-ID"), "listCatalog", func(sc *identity.Scope) error {
			items, receiptsErr := sc.Queries().GetPublicationAttemptReceipts(ctx, sc.OrganizationID(), id)
			if receiptsErr != nil {
				return receiptsErr
			}
			mapped := make([]map[string]any, 0, len(items))
			for _, item := range items {
				mapped = append(mapped, map[string]any{"id": item.ID, "attempt_id": item.AttemptID, "source": item.Source, "provider_state": item.ProviderState, "mapped_state": item.MappedState, "platform_item_id": item.PlatformItemID, "reason_code": item.ReasonCode, "reason": item.ReasonText, "observed_at": item.ObservedAt})
			}
			result = map[string]any{"items": mapped}
			return nil
		})
		writePublicationError(c, err, result)
	})

	r.POST("/api/v1/publications/:id/retry", func(c *gin.Context) {
		ctx, cancel := context.WithTimeout(c.Request.Context(), 15*time.Second)
		defer cancel()
		id, err := uuid.Parse(c.Param("id"))
		if err != nil || id == uuid.Nil {
			fail(c, http.StatusBadRequest, "INVALID_ARGUMENT", "发布任务编号无效", "correct")
			return
		}
		var input publicationRetryInput
		if decodeLimitedJSON(c, &input, 16<<10) != nil || input.Version < 1 || len(input.Reason) > 500 {
			fail(c, http.StatusBadRequest, "INVALID_ARGUMENT", "重试参数无效", "correct")
			return
		}
		_, token, _ := strings.Cut(c.GetHeader("Authorization"), " ")
		err = service.Authorized(ctx, token, c.Writer.Header().Get("X-Request-ID"), "retryStep", func(sc *identity.Scope) error {
			if err := sc.Queries().RetryPreparedPublication(ctx, sc.OrganizationID(), id, input.Version); err != nil {
				return err
			}
			return sc.Audit(ctx, "retryPreparedPublication", "publication", id, []byte(`{"reason":"internal_prepared"}`))
		})
		if err == nil {
			c.JSON(http.StatusAccepted, gin.H{"id": id, "state": "queued"})
			return
		}
		switch {
		case errors.Is(err, identity.ErrCredential):
			fail(c, http.StatusUnauthorized, "SESSION_EXPIRED", "会话失效", "refresh")
		case errors.Is(err, identity.ErrDenied):
			fail(c, http.StatusForbidden, "FORBIDDEN", "当前账号不能重试发布任务", "contact_admin")
		case errors.Is(err, pgx.ErrNoRows):
			fail(c, http.StatusConflict, "PUBLICATION_CONFLICT", "任务已变化或不允许自动重发", "refresh")
		default:
			fail(c, http.StatusServiceUnavailable, "UPSTREAM_UNAVAILABLE", "发布任务服务暂不可用", "wait")
		}
	})

	r.POST("/api/v1/publications/matrix", func(c *gin.Context) {
		ctx, cancel := context.WithTimeout(c.Request.Context(), 20*time.Second)
		defer cancel()
		_, token, _ := strings.Cut(c.GetHeader("Authorization"), " ")
		var input publicationMatrixInput
		if decodeLimitedJSON(c, &input, 64<<10) != nil {
			fail(c, http.StatusBadRequest, "INVALID_ARGUMENT", "投店矩阵参数无效", "correct")
			return
		}
		draftID, err := uuid.Parse(input.DraftID)
		if err != nil || draftID == uuid.Nil || len(input.ShopIDs) == 0 || len(input.ShopIDs) > 100 {
			fail(c, http.StatusBadRequest, "INVALID_ARGUMENT", "至少选择一家店铺且参数有效", "correct")
			return
		}
		shopIDs := make([]uuid.UUID, 0, len(input.ShopIDs))
		for _, raw := range input.ShopIDs {
			id, parseErr := uuid.Parse(raw)
			if parseErr != nil || id == uuid.Nil {
				fail(c, http.StatusBadRequest, "INVALID_ARGUMENT", "店铺编号无效", "correct")
				return
			}
			shopIDs = append(shopIDs, id)
		}
		var result db.PublicationMatrixResult
		err = service.Authorized(ctx, token, c.Writer.Header().Get("X-Request-ID"), "confirmSources", func(sc *identity.Scope) error {
			result, err = sc.Queries().CreatePublicationMatrix(ctx, sc.OrganizationID(), sc.Account().Member, db.PublicationMatrixRequest{DraftID: draftID, ShopIDs: shopIDs})
			return err
		})
		if err == nil {
			c.JSON(http.StatusAccepted, result)
			return
		}
		switch {
		case errors.Is(err, identity.ErrCredential):
			fail(c, http.StatusUnauthorized, "SESSION_EXPIRED", "会话失效", "refresh")
		case errors.Is(err, identity.ErrDenied):
			fail(c, http.StatusForbidden, "FORBIDDEN", "当前账号不能创建投店任务", "contact_admin")
		case errors.Is(err, pgx.ErrNoRows):
			fail(c, http.StatusConflict, "PUBLICATION_CONFLICT", "发布稿不存在或店铺不可用", "refresh")
		default:
			fail(c, http.StatusServiceUnavailable, "UPSTREAM_UNAVAILABLE", "投店任务服务暂不可用", "wait")
		}
	})
}

func publicationMaps(rows []db.PublicationRow) []map[string]any {
	result := make([]map[string]any, 0, len(rows))
	for _, row := range rows {
		result = append(result, publicationMap(row))
	}
	return result
}

func publicationMap(row db.PublicationRow) map[string]any {
	return map[string]any{
		"id": row.ID, "batch_id": row.BatchID, "product_id": row.ProductID, "shop_id": row.ShopID, "step_id": row.StepID,
		"shop_name": row.ShopName, "platform": row.Platform, "site": row.Site, "product_title": row.ProductTitle, "print_code": row.PrintCode, "state": row.State,
		"step_state": row.StepState, "progress": row.Progress, "step_row_version": row.StepVersion, "last_error": row.LastError,
		"created_at": row.CreatedAt, "updated_at": row.UpdatedAt, "row_version": row.RowVersion,
	}
}

func publicationHistoryMap(history db.PublicationHistory) map[string]any {
	attempts := make([]map[string]any, 0, len(history.Attempts))
	for _, item := range history.Attempts {
		attempt := map[string]any{
			"id": item.ID, "attempt_no": item.AttemptNo, "call_id": item.CallID, "state": item.State,
			"channel": item.Channel, "operation": item.Operation, "operation_key": item.OperationKey,
			"call_state": item.CallState, "provider_task_id": item.ProviderTaskID, "payload_hash": item.PayloadHash,
			"requested_at": item.RequestedAt, "updated_at": item.UpdatedAt,
		}
		if item.FinishedAt != nil {
			attempt["finished_at"] = item.FinishedAt
		}
		attempts = append(attempts, attempt)
	}
	receipts := make([]map[string]any, 0, len(history.Receipts))
	for _, item := range history.Receipts {
		receipts = append(receipts, map[string]any{
			"id": item.ID, "attempt_id": item.AttemptID, "event_key": item.EventKey, "source": item.Source,
			"provider_state": item.ProviderState, "mapped_state": item.MappedState,
			"platform_item_id": item.PlatformItemID, "reason_code": item.ReasonCode,
			"reason_text": item.ReasonText, "observed_at": item.ObservedAt,
		})
	}
	return map[string]any{"publication_id": history.PublicationID, "attempts": attempts, "receipts": receipts}
}

func writePublicationError(c *gin.Context, err error, result any) {
	if err == nil {
		c.JSON(http.StatusOK, result)
		return
	}
	switch {
	case errors.Is(err, identity.ErrCredential):
		fail(c, http.StatusUnauthorized, "SESSION_EXPIRED", "会话失效", "refresh")
	case errors.Is(err, identity.ErrDenied):
		fail(c, http.StatusForbidden, "FORBIDDEN", "当前账号不能查看发布任务", "contact_admin")
	case errors.Is(err, pgx.ErrNoRows):
		fail(c, http.StatusNotFound, "NOT_FOUND", "发布任务不存在", "none")
	default:
		fail(c, http.StatusServiceUnavailable, "UPSTREAM_UNAVAILABLE", "发布任务服务暂不可用", "wait")
	}
}

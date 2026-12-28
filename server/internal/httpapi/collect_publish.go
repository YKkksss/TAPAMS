package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"log/slog"
	"maps"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"tapams/server/internal/db"
	"tapams/server/internal/identity"
	m "tapams/server/internal/miaoshou"
)

// 入箱状态与正式上架状态独立。已受理只能由对应店铺的发布记录确认成功。
type publishOutcome struct {
	Status    string `json:"publish_status"`
	Published bool   `json:"published"`
	Error     string `json:"publish_error"`
	Message   string `json:"message"`
}

func (p publishOutcome) patch() json.RawMessage {
	data, _ := json.Marshal(p)
	return data
}

func (p publishOutcome) apply(reply gin.H) {
	reply["publish_status"] = p.Status
	reply["published"] = p.Published
	reply["publish_error"] = p.Error
	reply["message"] = p.Message
}

func failedPublish(status, reason string) publishOutcome {
	return publishOutcome{Status: status, Error: reason, Message: "已入箱，" + reason}
}

func sendCollectPublish(ctx context.Context, client m.Client, shopIDs []int64, detailID int64) publishOutcome {
	if len(shopIDs) == 0 || detailID <= 0 || ctx.Err() != nil {
		return failedPublish("skipped", "未提交上架，请到妙手核实")
	}
	seen := make(map[int64]bool, len(shopIDs))
	for _, id := range shopIDs {
		if id <= 0 || seen[id] {
			return failedPublish("skipped", "店铺范围无效，未提交上架")
		}
		seen[id] = true
	}
	err := client.PublishCollectBoxProducts(ctx, m.CollectBoxPublishRequest{ShopIDs: shopIDs, DetailIDs: []int64{detailID}})
	if errors.Is(err, m.ErrRequestRejected) {
		return failedPublish("failed", "上架请求被拒绝，请检查妙手发布记录。"+err.Error())
	}
	if err != nil {
		return failedPublish("unknown", "上架结果待核实，勿重复提交 · "+collectDiagnostic(err))
	}
	return publishOutcome{Status: "accepted", Message: "已入箱，妙手已受理上架，请在投店记录中查询结果"}
}

func publishShop(ctx context.Context, sc *identity.Scope, id uuid.UUID, external string) (db.ShopRow, error) {
	shops, err := sc.Queries().ListShops(ctx, sc.OrganizationID(), "", false)
	if err != nil {
		return db.ShopRow{}, err
	}
	number, err := strconv.ParseInt(external, 10, 64)
	if err == nil && number > 0 {
		for _, shop := range shops {
			if shop.ID == id && (tkQuery{site: "TH", shops: []int64{number}}).allowed([]db.ShopRow{shop}) {
				return shop, nil
			}
		}
	}
	return db.ShopRow{}, identity.ErrDenied
}

// 必须先提交已核实的入箱回执，再发起唯一一次上架请求。断线恢复只允许查询。
func finishCollectRequest(reply gin.H, publish bool, entries []collectEntry, detailID int64, save func([]json.RawMessage) error, send func() publishOutcome, update func(publishOutcome) error) {
	verified := reply["state"] == "created" && reply["verified"] == true && len(entries) > 0 && detailID > 0
	if publish {
		if verified {
			publishOutcome{Status: "submitting", Message: "已入箱，上架回执待核实"}.apply(reply)
		} else {
			reply["publish_status"] = "skipped"
			reply["message"] = strings.TrimSpace(reply["message"].(string)) + "，未提交上架"
		}
	}
	receipts := make([]json.RawMessage, len(entries))
	for i, entry := range entries {
		// 共用详情编号，每店回执只保存本店的任务编号和上架查询店号。
		receipt := maps.Clone(reply)
		receipt["id"] = entry.task.ID
		if publish && verified {
			receipt["publish_shop_id"] = strconv.FormatInt(entry.plan.item.ShopID, 10)
		}
		receipts[i], _ = json.Marshal(receipt)
	}
	delete(reply, "picture_ids")
	delete(reply, "reuse")
	if err := save(receipts); err != nil {
		reply["verified"] = false
		reply["message"] = "入箱回执未能确认保存，未提交上架，请人工核实，禁止重复创建"
		if publish {
			reply["publish_status"] = "unknown"
		}
		return
	}
	if !publish || !verified {
		return
	}
	result := send()
	if err := update(result); err != nil {
		result = publishOutcome{Status: "unknown", Message: "已入箱，上架回执未能确认保存，请查询结果，勿重复提交"}
	}
	result.apply(reply)
}

func resolvePublishStatus(state string, reason ...string) publishOutcome {
	switch state {
	case "success":
		return publishOutcome{Status: "published", Published: true, Message: "妙手已确认发布成功"}
	case "fail":
		if len(reason) > 0 && reason[0] != "" {
			return failedPublish("failed", "上架失败 · "+reason[0])
		}
		return failedPublish("failed", "上架失败，请查看妙手发布记录中的失败原因")
	case "cancel":
		return failedPublish("failed", "妙手上架任务已取消")
	case "processing":
		return publishOutcome{Status: "accepted", Message: "妙手正在发布，请稍后再查"}
	default:
		return publishOutcome{Message: "未查到唯一匹配记录，请稍后再查或到妙手核实"}
	}
}

// 按本系统回执和发布稿定位，不接受外部店号、详情号或商品数据，不会再次调用上架。
func collectPublishResultHandler(service *identity.Service) gin.HandlerFunc {
	return func(c *gin.Context) {
		var input struct {
			ID    uuid.UUID `json:"id"`
			Draft uuid.UUID `json:"draft_id"`
		}
		if decodeLimitedJSON(c, &input, 1024) != nil || input.ID == uuid.Nil || input.Draft == uuid.Nil {
			fail(c, 400, "INVALID_ARGUMENT", "请选择待核实的上架记录", "correct")
			return
		}
		ctx, cancel := context.WithTimeout(c.Request.Context(), 20*time.Second)
		defer cancel()
		_, token, _ := strings.Cut(c.GetHeader("Authorization"), " ")
		var result publishOutcome
		err := service.Authorized(ctx, token, c.Writer.Header().Get("X-Request-ID"), "authorizeSubmission", func(sc *identity.Scope) error {
			org := sc.OrganizationID()
			items, err := sc.Queries().ListCollectBoxItems(ctx, org, &input.Draft)
			if err != nil {
				return err
			}
			for _, item := range items {
				if item.ID != input.ID || item.State != "created" || item.DetailID == "" {
					continue
				}
				var stored struct {
					publishOutcome
					Verified bool   `json:"verified"`
					Shop     string `json:"publish_shop_id"`
				}
				if json.Unmarshal(item.ResponseSnapshot, &stored) != nil || !stored.Verified || stored.Shop == "" {
					return identity.ErrInput
				}
				if _, err := publishShop(ctx, sc, item.ShopID, stored.Shop); err != nil {
					return err
				}
				if stored.Status != "submitting" && stored.Status != "accepted" && stored.Status != "unknown" {
					result = stored.publishOutcome
					return nil
				}
				client, err := miaoshouClient(ctx, sc)
				if err != nil {
					return err
				}
				id, _ := strconv.ParseInt(stored.Shop, 10, 64)
				status, reason, err := client.CollectPublishResult(ctx, id, item.DetailID)
				if err != nil {
					return err
				}
				result = resolvePublishStatus(status, reason)
				if result.Status == "" || result.Status == stored.Status {
					return nil
				}
				return sc.Queries().UpdateCollectPublish(ctx, org, item.ID, item.DetailID, stored.Status, result.patch())
			}
			return identity.ErrInput
		})
		if err != nil {
			writeCollectBoxError(c, err)
			return
		}
		c.JSON(http.StatusOK, result)
	}
}

func watchCollectPublish(ctx context.Context, pool *pgxpool.Pool) {
	ticker := time.NewTicker(5 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			orgs, err := db.New(pool).RuntimeOrganizations(ctx)
			if err != nil {
				continue
			}
			for _, o := range orgs {
				j := &collectJobRun{pool: pool, work: db.CollectWork{Org: uuid.UUID(o.Bytes)}}
				if err := j.pollPublish(ctx); err != nil && !errors.Is(err, pgx.ErrNoRows) && ctx.Err() == nil {
					slog.Warn("上架结果查询未完成", "org", j.work.Org)
				}
			}
		}
	}
}

func (j *collectJobRun) pollPublish(parent context.Context) error {
	ctx, cancel := context.WithTimeout(parent, 30*time.Second)
	defer cancel()
	var p db.PublishCheck
	err := j.transaction(ctx, false, func(sc *identity.Scope) error {
		var e error
		p, e = sc.Queries().ClaimPublishCheck(ctx, j.work.Org)
		return e
	})
	if err != nil {
		return err
	}
	j.work.Member = p.Member
	var client m.Client
	err = j.transaction(ctx, true, func(sc *identity.Scope) error {
		if _, e := publishShop(ctx, sc, p.Shop, p.External); e != nil {
			return e
		}
		var e error
		client, e = miaoshouClient(ctx, sc)
		return e
	})
	var status, reason string
	if err == nil {
		external, _ := strconv.ParseInt(p.External, 10, 64)
		status, reason, err = client.CollectPublishResult(ctx, external, p.Detail)
	}
	result := resolvePublishStatus(status, reason)
	finished := p.Attempts >= 10 && result.Status != "published" && result.Status != "failed"
	if finished {
		msg := "多次查询仍未确认上架结果，请手动查询或到妙手核实"
		if err != nil {
			msg += " · " + collectDiagnostic(err)
		}
		result = failedPublish("unknown", msg)
	} else if result.Status == "" || result.Status == p.Previous {
		return nil
	}
	patch := result.patch()
	if finished {
		patch, _ = json.Marshal(struct {
			publishOutcome
			Finished bool `json:"poll_finished"`
		}{result, true})
	}
	return j.transaction(parent, false, func(sc *identity.Scope) error {
		return sc.Queries().UpdateCollectPublish(parent, j.work.Org, p.ID, p.Detail, p.Previous, patch)
	})
}

package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"maps"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"tapams/server/internal/db"
	"tapams/server/internal/identity"
	m "tapams/server/internal/miaoshou"
)

type collectAbsence struct {
	Draft     uuid.UUID           `json:"draft_id"`
	Code      string              `json:"print_code"`
	Versions  map[uuid.UUID]int64 `json:"versions"`
	Confirmed bool                `json:"confirmed_absent"`
}

// 旧同步请求没有 job_id，使用同一事务的创建时间和回执中完整的店铺列表识别。
func recoverableCollect(item db.CollectBoxItem, account identity.Account) (string, []uuid.UUID) {
	if item.State != "uncertain" || item.DetailID != "" || item.PrintCode == "" ||
		(account.Role != "admin" && (account.Role != "operator" || account.Member != item.Actor)) {
		return "", nil
	}
	var req struct {
		Job  string `json:"job_id"`
		Size int    `json:"group_size"`
	}
	var r struct {
		Shops               []uuid.UUID     `json:"shop_ids"`
		Phase               string          `json:"phase"`
		Detail              json.RawMessage `json:"detail_id"`
		Hint                bool            `json:"detail_hint"`
		Status              string          `json:"publish_status"`
		Verified, Published bool
	}
	if json.Unmarshal(item.RequestSnapshot, &req) != nil || json.Unmarshal(item.ResponseSnapshot, &r) != nil ||
		r.Verified || r.Published || len(r.Detail) > 0 || r.Hint || r.Status != "" && r.Status != "skipped" {
		return "", nil
	}
	if r.Phase != "creating" && !(r.Phase == "" && item.LastError == "创建结果待核实，禁止重复提交") {
		return "", nil
	}
	if len(r.Shops) == 0 {
		r.Shops = []uuid.UUID{item.ShopID}
	}
	if !slices.Contains(r.Shops, item.ShopID) {
		return "", nil
	}
	if req.Job != "" {
		if req.Size != len(r.Shops) {
			return "", nil
		}
		return req.Job, r.Shops
	}
	return item.CreatedAt.UTC().Format(time.RFC3339Nano), r.Shops
}

func (in collectAbsence) group(items []db.CollectBoxItem, account identity.Account) ([]db.CollectBoxItem, error) {
	var group string
	var scope []uuid.UUID
	rows := make([]db.CollectBoxItem, 0, len(in.Versions))
	seen := map[uuid.UUID]bool{}
	for _, item := range items {
		version, ok := in.Versions[item.ID]
		if !ok {
			continue
		}
		key, shops := recoverableCollect(item, account)
		if key == "" || item.DraftID != in.Draft || item.PrintCode != in.Code || version != item.RowVersion || seen[item.ShopID] {
			return nil, db.ErrShopConflict
		}
		if len(rows) == 0 {
			group, scope = key, shops
		}
		if key != group || !slices.Equal(scope, shops) {
			return nil, db.ErrShopConflict
		}
		seen[item.ShopID] = true
		rows = append(rows, item)
	}
	if !in.Confirmed || len(rows) == 0 || len(rows) != len(in.Versions) || len(scope) != len(rows) {
		return nil, db.ErrShopConflict
	}
	for _, shop := range scope {
		if !seen[shop] {
			return nil, db.ErrShopConflict
		}
		delete(seen, shop)
	}
	return rows, nil
}

// 复查前后都核实权限、回执版本和店铺归属。查询妙手时不占用数据库事务。
func confirmCollectAbsent(service *identity.Service) gin.HandlerFunc {
	return func(c *gin.Context) {
		var input collectAbsence
		if decodeLimitedJSON(c, &input, 16384) != nil || !input.Confirmed || input.Draft == uuid.Nil || input.Code == "" || len(input.Versions) < 1 || len(input.Versions) > 100 {
			fail(c, 400, "INVALID_ARGUMENT", "请核实全部店铺均未创建，并确认印花编号", "correct")
			return
		}
		ctx, cancel := context.WithTimeout(c.Request.Context(), 23*time.Second)
		defer cancel()
		_, token, _ := strings.Cut(c.GetHeader("Authorization"), " ")
		var client m.Client
		var shops map[string]bool
		check := func(commit bool) error {
			return service.Authorized(ctx, token, c.Writer.Header().Get("X-Request-ID"), "authorizeSubmission", func(sc *identity.Scope) error {
				org := sc.OrganizationID()
				items, err := sc.Queries().ListCollectBoxItems(ctx, org, &input.Draft)
				if err != nil {
					return err
				}
				rows, err := input.group(items, sc.Account())
				if err != nil {
					return err
				}
				current, err := miaoshouClient(ctx, sc)
				if err != nil {
					return err
				}
				all, err := sc.Queries().ListShops(ctx, org, "", false)
				if err != nil {
					return err
				}
				ids := map[string]bool{}
				for _, item := range rows {
					for _, s := range all {
						if s.ID != item.ShopID {
							continue
						}
						id, e := strconv.ParseInt(s.ExternalShopID, 10, 64)
						if e != nil || id <= 0 || !(tkQuery{site: "TH", shops: []int64{id}}).allowed([]db.ShopRow{s}) {
							return identity.ErrDenied
						}
						ids[s.ExternalShopID] = true
					}
				}
				if len(ids) != len(rows) {
					return identity.ErrDenied
				}
				if !commit {
					client, shops = current, ids
					return nil
				}
				if client != current || !maps.Equal(shops, ids) {
					return db.ErrShopConflict
				}
				for _, item := range rows {
					if err := sc.Queries().ConfirmCollectAbsent(ctx, org, item); err != nil {
						return err
					}
				}
				raw, _ := json.Marshal(input)
				return sc.Audit(ctx, "collect.confirm_absent", "product", input.Draft, raw)
			})
		}
		err := check(false)
		if err == nil {
			err = client.CheckCollectConflict(ctx, input.Code, shops)
			if errors.Is(err, m.ErrPossibleCollect) {
				fail(c, 409, "COLLECT_CANDIDATE", "妙手有相同印花编号的疑似商品，请核对原商品，已保留防重保护", "reconcile")
				return
			}
			if err != nil {
				fail(c, 503, "COLLECT_UNCHECKED", "未能完整复查妙手采集箱，已保留防重保护", "reconcile")
				return
			}
			err = check(true)
		}
		if errors.Is(err, db.ErrShopConflict) {
			fail(c, 409, "STALE_RECEIPT", "印花编号、店铺范围或回执不匹配，请刷新任务详情", "refresh")
			return
		}
		if err != nil {
			writeCollectBoxError(c, err)
			return
		}
		c.JSON(200, gin.H{"released": true})
	}
}

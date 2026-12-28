package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"tapams/server/internal/db"
	"tapams/server/internal/identity"
	"tapams/server/internal/miaoshou"
	"time"
)

func registerDrafts(r *gin.Engine, service *identity.Service, cache tkCache) {
	handle := func(c *gin.Context) {
		ctx, cancel := context.WithTimeout(c.Request.Context(), 25*time.Second)
		defer cancel()
		_, token, _ := strings.Cut(c.GetHeader("Authorization"), " ")
		permission := "listCatalog"
		if c.Request.Method == "POST" {
			permission = "confirmSources"
		}
		isCatalog := strings.HasSuffix(c.Request.URL.Path, "/shop-catalog")
		if isCatalog && c.Request.Method == "POST" {
			permission = "manageCatalog"
		}
		var result interface{}
		err := service.Authorized(ctx, token, c.Writer.Header().Get("X-Request-ID"), permission, func(sc *identity.Scope) error {
			if isCatalog {
				style, e := uuid.Parse(c.Query("style"))
				if e != nil || style == uuid.Nil {
					return identity.ErrInput
				}
				if c.Request.Method == "GET" {
					result, e = sc.Queries().ShopCatalog(ctx, sc.OrganizationID(), style, 0)
					return e
				}
				var doc db.ShopCatalog
				if decodeLimitedJSON(c, &doc, 4<<20) != nil {
					return identity.ErrInput
				}
				rows, e := sc.Queries().ListShops(ctx, sc.OrganizationID(), "", false)
				if e != nil {
					return e
				}
				for _, p := range doc.Shops {
					id, e := strconv.ParseInt(p.Shop, 10, 64)
					if e != nil || !(tkQuery{site: "TH", shops: []int64{id}}).allowed(rows) {
						return identity.ErrInput
					}
				}
				result, e = sc.Queries().AppendShopCatalog(ctx, sc.OrganizationID(), sc.Account().Member, style, doc)
				if e != nil {
					return e
				}
				return sc.Audit(ctx, "catalog.shop.save", "style", style, []byte("{}"))
			}
			if c.Request.Method == "GET" {
				var e error
				var id uuid.UUID
				if raw := c.Query("id"); raw != "" {
					id, e = uuid.Parse(raw)
					if e != nil || id == uuid.Nil {
						return identity.ErrInput
					}
				}
				version, ve := strconv.Atoi(c.DefaultQuery("revision", "0"))
				limit, le := strconv.Atoi(c.DefaultQuery("limit", "0"))
				offset, oe := strconv.Atoi(c.DefaultQuery("offset", "0"))
				if ve != nil || le != nil || oe != nil || version < 0 || version > 100001 || (version > 0 && id == uuid.Nil) || limit < 0 || limit > 100 || offset < 0 || offset > 1000000 {
					return identity.ErrInput
				}
				result, e = sc.Queries().DraftPage(ctx, sc.OrganizationID(), id, version, limit, offset)
				return e
			}

			if strings.HasSuffix(c.Request.URL.Path, "/preflight") {
				var input struct {
					Targets []db.DraftTarget `json:"targets"`
				}
				if decodeLimitedJSON(c, &input, 256<<10) != nil || len(input.Targets) < 1 || len(input.Targets) > 400 {
					return identity.ErrInput
				}
				seenTargets := map[string]bool{}
				for _, target := range input.Targets {
					key := target.Draft.String() + ":" + target.Shop.String() + ":" + strconv.Itoa(target.Revision)
					if seenTargets[key] || target.Draft == uuid.Nil || target.Shop == uuid.Nil || target.Revision < 1 {
						return identity.ErrInput
					}
					seenTargets[key] = true
				}
				shops, err := sc.Queries().ListShops(ctx, sc.OrganizationID(), "", false)
				if err != nil {
					return err
				}
				allowed := map[string]db.ShopRow{}
				for _, shop := range shops {
					id, e := strconv.ParseInt(shop.ExternalShopID, 10, 64)
					query := tkQuery{site: "TH", shops: []int64{id}}
					if e == nil && id > 0 && query.allowed([]db.ShopRow{shop}) {
						allowed[shop.ID.String()] = shop
					}
				}
				checked := map[string]tkSnapshot{}
				type assessment struct {
					db.DraftAssessment
					CollectOnly bool `json:"collect_only"`
				}
				list := make([]assessment, 0, len(input.Targets))
				for _, t := range input.Targets {
					shop, ok := allowed[t.Shop.String()]
					if !ok {
						list = append(list, assessment{db.DraftAssessment{DraftTarget: t, Reasons: []string{"SHOP_UNAVAILABLE"}, Findings: []db.DraftFinding{{Code: "SHOP_UNAVAILABLE", Path: "shop", Message: "授权已变化或无权访问"}}}, true})
						continue
					}
					check, err := sc.Queries().PreflightDraft(ctx, sc.OrganizationID(), t, shop)
					if err != nil {
						return err
					}
					if len(check.Reasons) == 0 {
						client, e := miaoshouClient(ctx, sc)
						if e != nil || !currentListingRules(ctx, cache, client, sc.OrganizationID().String(), shop.ExternalShopID, check.Config, checked) {
							check.Reasons = append(check.Reasons, "RULES_STALE")
							check.Findings = append(check.Findings, db.DraftFinding{Code: "RULES_STALE", Path: "settings.category", Message: "请刷新类目和仓库资料，核对产品属性、选项及本店规格后保存"})
						}
					}
					if len(check.Reasons) == 0 {
						shopID, parseErr := strconv.ParseInt(shop.ExternalShopID, 10, 64)
						if parseErr != nil || shopID <= 0 {
							check.Reasons = append(check.Reasons, "SINGLE_CONFIG")
							check.Findings = append(check.Findings, db.DraftFinding{Code: "SINGLE_CONFIG", Path: "settings.shop", Message: "店铺外部编号无效"})
						} else if _, err := loadSinglePlan(ctx, sc, check, shopID); err == errListingMoney {
							check.Reasons = append(check.Reasons, "PRICE_INVALID")
							check.Findings = append(check.Findings, db.DraftFinding{Code: "PRICE_INVALID", Path: "target.cny_thb_rate", Message: err.Error()})
						} else if err != nil {
							check.Reasons = append(check.Reasons, "SINGLE_CONFIG")
							check.Findings = append(check.Findings, db.DraftFinding{Code: "SINGLE_CONFIG", Path: "settings", Message: "请检查店铺类目、属性、售价、库存、仓库及图片配置"})
						}
					}
					list = append(list, assessment{check, true})
				}
				result = list
				return nil
			}

			if strings.HasSuffix(c.Request.URL.Path, "/delete") {
				var input struct {
					ID uuid.UUID `json:"id"`
				}
				if decodeLimitedJSON(c, &input, 16<<10) != nil || input.ID == uuid.Nil {
					return identity.ErrInput
				}
				hasPublications, e := sc.Queries().RetireDraft(ctx, sc.OrganizationID(), input.ID)
				if e != nil {
					return e
				}
				result = gin.H{"id": input.ID, "retired": true, "has_publications": hasPublications}
				return sc.Audit(ctx, "draft.retire", "product", input.ID, []byte(`{"mode":"local"}`))
			}

			if strings.HasSuffix(c.Request.URL.Path, "/revisions") {
				var edit db.DraftRevision
				if decodeLimitedJSON(c, &edit, 256<<10) != nil {
					return identity.ErrInput
				}
				if err := sc.Queries().SaveRevision(ctx, sc.OrganizationID(), sc.Account().Member, edit); err != nil {
					return err
				}
				result = gin.H{"id": edit.ID, "revision": edit.Previous + 1}
				return sc.Audit(ctx, "draft.revise", "product", edit.ID, []byte("{}"))
			}
			var d db.Draft
			if decodeLimitedJSON(c, &d, 256<<10) != nil {
				return identity.ErrInput
			}
			if e := sc.Queries().SaveDraft(ctx, sc.OrganizationID(), sc.Account().Member, d); e != nil {
				return e
			}
			result = gin.H{"id": d.ID}
			return sc.Audit(ctx, "draft.create", "product", d.ID, []byte("{}"))
		})
		switch {
		case err == nil:
			c.JSON(200, result)
		case errors.Is(err, identity.ErrCredential):
			fail(c, 401, "SESSION_EXPIRED", "会话失效", "refresh")
		case errors.Is(err, identity.ErrDenied):
			fail(c, 403, "FORBIDDEN", "操作受限", "contact_admin")
		case errors.Is(err, identity.ErrInput):
			fail(c, 400, "INVALID_ARGUMENT", "发布稿参数无效", "correct")
		case errors.Is(err, pgx.ErrNoRows):
			if isCatalog {
				fail(c, 409, "CATALOG_CONFLICT", "请核对店铺资料和图片模板。若已被其他人修改，请重新读取。", "refresh")
				return
			}
			fail(c, 409, "DRAFT_CONFLICT", "请核对印花、商品版本与图片规格", "refresh")
		default:
			fail(c, 503, "UPSTREAM_UNAVAILABLE", "发布稿服务不可用", "wait")
		}
	}
	r.GET("/api/v1/publication-drafts", handle)
	r.GET("/api/v1/publication-drafts/shop-catalog", handle)
	r.POST("/api/v1/publication-drafts/shop-catalog", handle)
	r.POST("/api/v1/publication-drafts", handle)
	r.POST("/api/v1/publication-drafts/revisions", handle)
	r.POST("/api/v1/publication-drafts/preflight", handle)
	r.POST("/api/v1/publication-drafts/delete", handle)
}

// 只查本组织当前账号的缓存，不在预检中触发外部读取或续期。
func currentListingRules(ctx context.Context, cache tkCache, client miaoshou.Client, org, shop string, config json.RawMessage, seen map[string]tkSnapshot) bool {
	var attrs struct {
		Item struct {
			CID        string                                `json:"cid"`
			Attributes []miaoshou.CollectBoxProductAttribute `json:"productAttributes"`
		} `json:"miaoshou"`
		Meta struct {
			Shops      []string             `json:"shop_ids"`
			CID        string               `json:"cid"`
			Times      []time.Time          `json:"dictionary_times"`
			Warehouses map[string]string    `json:"warehouses"`
			Profiles   map[string]shopSales `json:"shop_sales"`
		} `json:"miaoshou_metadata"`
	}
	if cache == nil || json.Unmarshal(config, &attrs) != nil || len(attrs.Meta.Times) != 2 || !slices.Contains(attrs.Meta.Shops, shop) {
		return false
	}
	if !currentShopSales(ctx, cache, org, client, shop, attrs.Meta.CID, attrs.Meta.Profiles) {
		return false
	}
	for i, kind := range []string{"category-metadata", "warehouses"} {
		args := url.Values{"shop_ids": {strings.Join(attrs.Meta.Shops, ",")}}
		if i == 0 {
			args.Set("site", "TH")
			args.Set("cid", attrs.Meta.CID)
		}
		query, err := parseTKQuery(kind, args)
		if err != nil {
			return false
		}
		key := query.key(org, client)
		snapshot, found := seen[key]
		if !found {
			raw, e := cache.load(ctx, key)
			if e != nil || json.Unmarshal(raw, &snapshot) != nil || len(snapshot.Data) == 0 || snapshot.Data[0] != '{' {
				return false
			}
			seen[key] = snapshot
		}
		if i == 0 && (attrs.Item.CID != attrs.Meta.CID || !productSelectionsValid(snapshot.Data, attrs.Item.Attributes)) {
			return false
		}
		if i == 1 && !warehouseAvailable(snapshot.Data, shop, attrs.Meta.Warehouses[shop]) {
			return false
		}
		at := snapshot.At
		if !at.Equal(attrs.Meta.Times[i]) || time.Since(at) < 0 || time.Since(at) >= 15*time.Minute {
			return false
		}
	}
	return true
}

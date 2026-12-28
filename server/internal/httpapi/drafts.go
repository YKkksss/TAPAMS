package httpapi

import (
	"context"
	"errors"
	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"strconv"
	"strings"
	"tapams/server/internal/db"
	"tapams/server/internal/identity"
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
		var unavailableShop string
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
				result, e = sc.Queries().AppendShopCatalog(ctx, sc.OrganizationID(), sc.Account().Member, style, doc, func(shop string) bool {
					id, err := strconv.ParseInt(shop, 10, 64)
					if err == nil && (tkQuery{site: "TH", shops: []int64{id}}).allowed(rows) {
						return true
					}
					unavailableShop = "目标店铺"
					for _, row := range rows {
						if row.ExternalShopID == shop {
							unavailableShop = row.Name
							break
						}
					}
					return false
				})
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
				client, clientErr := miaoshouClient(ctx, sc)
				rules := newListingCheck(sc.OrganizationID().String(), client, cache, shops)
				type assessment struct {
					db.DraftAssessment
					CollectOnly      bool `json:"collect_only"`
					PublishSupported bool `json:"publish_supported"`
				}
				list := make([]assessment, 0, len(input.Targets))
				for _, t := range input.Targets {
					shop, ok := allowed[t.Shop.String()]
					if !ok {
						list = append(list, assessment{db.DraftAssessment{DraftTarget: t, Reasons: []string{"SHOP_UNAVAILABLE"}, Findings: []db.DraftFinding{{Code: "SHOP_UNAVAILABLE", Path: "shop", Message: "授权已变化或无权访问"}}}, true, false})
						continue
					}
					if clientErr != nil {
						check := db.DraftAssessment{DraftTarget: t}
						dictionaryProblem("妙手账号资料").addTo(&check)
						list = append(list, assessment{check, true, false})
						continue
					}
					check, err := checkDelivery(ctx, sc, rules, t, shop)
					if err != nil {
						return err
					}
					if len(check.Reasons) == 0 {
						shopID, _ := strconv.ParseInt(shop.ExternalShopID, 10, 64)
						if _, issue := rules.checkedPlan(ctx, sc, check, shopID); issue != nil {
							issue.addTo(&check)
						}
					}
					list = append(list, assessment{check, true, len(check.Reasons) == 0})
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
		case errors.Is(err, db.ErrCatalogShopUnavailable):
			fail(c, 400, "INVALID_ARGUMENT", unavailableShop+" 暂不可用，只能保留原方案。请到店铺库核对授权和启用状态。", "correct")
		case isCatalog && errors.Is(err, identity.ErrInput):
			fail(c, 400, "INVALID_ARGUMENT", "刊登配置格式有误，请核对本款模板和店铺方案。", "correct")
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

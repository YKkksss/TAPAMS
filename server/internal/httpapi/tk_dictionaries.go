package httpapi

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/redis/go-redis/v9"
	"golang.org/x/sync/singleflight"

	"tapams/server/internal/db"
	"tapams/server/internal/identity"
	"tapams/server/internal/miaoshou"
)

type tkCache interface {
	load(context.Context, string) ([]byte, error)
	save(context.Context, string, []byte, time.Duration) error
}

type redisTKCache struct{ client *redis.Client }

func (r redisTKCache) load(ctx context.Context, key string) ([]byte, error) {
	return r.client.Get(ctx, key).Bytes()
}
func (r redisTKCache) save(ctx context.Context, key string, value []byte, ttl time.Duration) error {
	return r.client.Set(ctx, key, value, ttl).Err()
}

const listingDictionaryTTL = 15 * time.Minute

type tkSnapshot struct {
	Data   json.RawMessage `json:"data"`
	At     time.Time       `json:"fetched_at"`
	Source string          `json:"source"`
}

var errTKStorage = errors.New("妙手字典存储失败")
var errTKShop = errors.New("店铺不可用")
var tkDictionaryRequests singleflight.Group

type tkQuery struct {
	kind, site, name, token, siteType string
	cid                               int64
	shops                             []int64
	page, size                        int
	refresh                           bool
}

func parseTKQuery(kind string, args url.Values) (tkQuery, error) {
	q := tkQuery{kind: kind, site: strings.ToUpper(strings.TrimSpace(args.Get("site")))}
	bad := identity.ErrInput
	for _, values := range args {
		if len(values) != 1 || strings.ContainsAny(values[0], "\r\n\x00") {
			return q, bad
		}
	}
	if (kind == "category-tree" || kind == "category-metadata") && q.site == "" {
		return q, bad
	}
	if q.site == "" {
		q.site = "TH"
	}
	if q.site != "TH" {
		return q, bad
	}
	switch args.Get("refresh") {
	case "", "0":
	case "1":
		q.refresh = true
	default:
		return q, bad
	}
	switch kind {
	case "category-tree", "site-defaults":
	case "price-templates":
		q.name = strings.TrimSpace(args.Get("name"))
		q.siteType = args.Get("site_type")
		if len([]rune(q.name)) > 255 || !slices.Contains([]string{"", "cross_border", "mainland"}, q.siteType) {
			return q, bad
		}
		q.page, q.size = 1, 20
		if args.Has("page_no") {
			q.page, _ = strconv.Atoi(args.Get("page_no"))
		}
		if args.Has("page_size") {
			q.size, _ = strconv.Atoi(args.Get("page_size"))
		}
		if q.page < 1 || q.page > 10000 || q.size < 1 || q.size > 20 {
			return q, bad
		}
	case "category-metadata", "warehouses", "brands", "manufacturers", "responsible-persons":
		raw := args.Get("shop_id")
		if kind == "category-metadata" || kind == "warehouses" {
			raw = args.Get("shop_ids")
		} else if strings.Contains(raw, ",") {
			return q, bad
		}
		if kind == "category-metadata" {
			cid, err := strconv.ParseInt(args.Get("cid"), 10, 64)
			if err != nil || cid <= 0 {
				return q, bad
			}
			q.cid = cid
			// 商品库按站点获取通用规则；显式传入的店铺列表仍须完整校验。
			if !args.Has("shop_ids") {
				return q, nil
			}
		}
		if kind == "brands" {
			q.name = strings.TrimSpace(args.Get("brand_name"))
			q.token = args.Get("next_page_token")
			if len([]rune(q.name)) > 255 || len([]rune(q.token)) > 255 {
				return q, bad
			}
		}
		for _, part := range strings.Split(raw, ",") {
			id, err := strconv.ParseInt(strings.TrimSpace(part), 10, 64)
			if err != nil || id <= 0 || len(q.shops) >= 100 {
				return q, bad
			}
			q.shops = append(q.shops, id)
		}
		slices.Sort(q.shops)
		q.shops = slices.Compact(q.shops)
	default:
		return q, bad
	}
	return q, nil
}

func (q tkQuery) allowed(rows []db.ShopRow) bool {
	for _, id := range q.shops {
		if !slices.ContainsFunc(rows, func(s db.ShopRow) bool {
			platform := strings.ToLower(strings.TrimSpace(s.Platform))
			return s.ExternalShopID == strconv.FormatInt(id, 10) && (platform == "tiktok" || platform == "tk" || platform == "tiktok_shop" || platform == "tiktok shop") &&
				strings.EqualFold(s.Site, q.site) && s.Provider == "miaoshou" && s.AuthState == "active" && s.PublishEnabled && s.RemovedAt == nil &&
				(s.AuthExpiresAt == nil || s.AuthExpiresAt.After(time.Now()))
		}) {
			return false
		}
	}
	return true
}

func (q tkQuery) read(ctx context.Context, client miaoshou.Client) (json.RawMessage, error) {
	switch q.kind {
	case "category-tree":
		return client.GetCategoryTreeBySite(ctx, q.site)
	case "category-metadata":
		return client.GetCategoryMetadata(ctx, q.site, q.cid, q.shops)
	case "warehouses":
		return client.GetShopWarehouseList(ctx, q.shops)
	case "brands":
		return client.GetBrandList(ctx, q.shops[0], q.name, q.token)
	case "manufacturers":
		return client.GetManufacturerList(ctx, q.shops[0], q.refresh)
	case "responsible-persons":
		return client.GetResponsiblePersonList(ctx, q.shops[0], q.refresh)
	case "price-templates":
		return client.GetPriceTemplateList(ctx, q.name, q.site, q.siteType, q.page, q.size)
	case "site-defaults":
		return client.GetSiteDefaultSetting(ctx)
	}
	return nil, identity.ErrInput
}

// 凭据和翻页参数不出现在键名中；强制刷新仍更新同一份快照。
func (q tkQuery) key(org string, client miaoshou.Client) string {
	scope, _ := json.Marshal([]interface{}{client.AppKey, client.BaseURL, q.site, q.cid, q.shops, q.name, q.token, q.siteType, q.page, q.size})
	return fmt.Sprintf("tapams:tk:v1:%s:%s:%x", org, q.kind, sha256.Sum256(scope))
}

func (q tkQuery) resolve(ctx context.Context, org string, client miaoshou.Client, cache tkCache) (tkSnapshot, error) {
	var cached tkSnapshot
	if cache == nil {
		return cached, errTKStorage
	}
	key := q.key(org, client)
	raw, err := cache.load(ctx, key)
	if err != nil && !errors.Is(err, redis.Nil) {
		return cached, errTKStorage
	}
	valid := err == nil && json.Unmarshal(raw, &cached) == nil && len(cached.Data) > 0 && cached.Data[0] == '{' && !cached.At.IsZero()
	if age := time.Since(cached.At); valid && !q.refresh && age >= 0 && age < listingDictionaryTTL {
		cached.Source = "cache"
		return cached, nil
	}
	// 同一组织、账号、站点和参数的并发读取只允许一个外部请求，避免多窗口刷新造成限流。
	value, callErr, _ := tkDictionaryRequests.Do(key, func() (any, error) {
		remote, cancel := context.WithTimeout(ctx, 12*time.Second)
		defer cancel()
		data, readErr := q.read(remote, client)
		if readErr != nil {
			return nil, readErr
		}
		fresh := tkSnapshot{data, time.Now().UTC(), "live"}
		encoded, marshalErr := json.Marshal(fresh)
		ttl := 30 * 24 * time.Hour
		if q.name != "" || q.token != "" || q.page > 1 {
			ttl = 24 * time.Hour
		}
		if marshalErr != nil || cache.save(ctx, key, encoded, ttl) != nil {
			return nil, errTKStorage
		}
		return fresh, nil
	})
	if callErr != nil {
		if valid && errors.Is(callErr, miaoshou.ErrUnavailable) && !errors.Is(callErr, miaoshou.ErrRequestRejected) && ctx.Err() == nil {
			cached.Source = "fallback"
			return cached, nil
		}
		return tkSnapshot{}, callErr
	}
	fresh, ok := value.(tkSnapshot)
	if !ok || len(fresh.Data) == 0 {
		return tkSnapshot{}, errTKStorage
	}
	return fresh, nil
}

func registerTKDictionaries(r *gin.Engine, auth *identity.Service, cache tkCache) {
	for _, kind := range []string{"category-tree", "category-metadata", "tk/warehouses", "tk/brands", "tk/manufacturers", "tk/responsible-persons", "tk/price-templates", "tk/site-defaults"} {
		r.GET("/api/v1/miaoshou/"+kind, func(c *gin.Context) {
			ctx, cancel := context.WithTimeout(c.Request.Context(), 20*time.Second)
			defer cancel()
			_, token, _ := strings.Cut(c.GetHeader("Authorization"), " ")
			query, err := parseTKQuery(strings.TrimPrefix(kind, "tk/"), c.Request.URL.Query())
			if err != nil {
				writeMiaoshouReadError(c, err)
				return
			}
			var reply tkSnapshot
			err = auth.Authorized(ctx, token, c.Writer.Header().Get("X-Request-ID"), "listCatalog", func(sc *identity.Scope) error {
				if len(query.shops) > 0 {
					rows, e := sc.Queries().ListShops(ctx, sc.OrganizationID(), "", false)
					if e != nil {
						return e
					}
					if !query.allowed(rows) {
						return errTKShop
					}
				}
				client, e := miaoshouClient(ctx, sc)
				if e != nil {
					return e
				}
				reply, e = query.resolve(ctx, sc.OrganizationID().String(), client, cache)
				if e == nil && c.Query("snapshot") == "1" {
					return attachShopSales(ctx, cache, sc.OrganizationID().String(), client, query, c.Query("style_code"), &reply)
				}
				return e
			})
			if errors.Is(err, errTKStorage) {
				fail(c, 503, "TK_STORAGE", "无法保存或读取妙手字典，请稍后重试", "wait")
				return
			}
			if errors.Is(err, errTKShop) {
				fail(c, 409, "TK_SHOP", "请重新选择已授权的泰国 TikTok 店铺", "refresh")
				return
			}
			if err != nil {
				writeMiaoshouReadError(c, err)
				return
			}
			c.Header("Cache-Control", "private, no-store")
			c.Header("X-Miaoshou-Dictionary-Source", reply.Source)
			c.Header("X-Miaoshou-Dictionary-Fetched-At", reply.At.Format(time.RFC3339))
			if c.Query("snapshot") == "1" {
				c.JSON(http.StatusOK, reply)
				return
			}
			c.Data(http.StatusOK, "application/json; charset=utf-8", reply.Data)
		})
	}
}

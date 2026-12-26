package httpapi

import (
	"context"
	"errors"
	"net/http"
	"encoding/json"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"tapams/server/internal/db"
	"tapams/server/internal/identity"
	"tapams/server/internal/miaoshou"
)

type shopWrite struct {
	Platform       string `json:"platform"`
	Site           string `json:"site"`
	ExternalShopID string `json:"external_shop_id"`
	Name           string `json:"name"`
	Enabled        *bool  `json:"enabled"`
	RowVersion     int64  `json:"row_version"`
}

func registerShops(r *gin.Engine, service *identity.Service) {
	r.GET("/api/v1/shops", shopHandler(service, "list"))
	r.GET("/api/v1/shops/candidates", shopHandler(service, "candidates"))
	r.POST("/api/v1/shops", shopHandler(service, "create"))
	r.POST("/api/v1/shops/select", shopHandler(service, "select"))
	r.PUT("/api/v1/shops/:id", shopHandler(service, "update"))
	r.DELETE("/api/v1/shops/:id", shopHandler(service, "delete"))
	r.POST("/api/v1/shops/:id/restore", shopHandler(service, "restore"))
	r.POST("/api/v1/shops/sync", shopHandler(service, "sync"))
	r.GET("/api/v1/miaoshou/category-tree", miaoshouCategoryTreeHandler(service))
	r.GET("/api/v1/miaoshou/category-metadata", miaoshouMetadataHandler(service))
	r.GET("/api/v1/miaoshou/collect-box/:detail_id/shop/:shop_id", miaoshouCollectBoxDetailHandler(service))
}

type shopSyncTarget struct{ Platform, Site string }

// shopSyncResult 记录每个妙手同步目标的观测结果。
// 妙手店铺列表接口没有返回可验证的总数，因此 returned 只能表示观测到的数量，
// 不能据此推断远端不存在其他店铺。
type shopSyncResult struct {
	Platform  string `json:"platform"`
	Site      string `json:"site"`
	Returned  int    `json:"returned"`
	Refreshed int    `json:"refreshed"`
}

var defaultShopSyncTargets = []shopSyncTarget{
	{Platform: "tiktok", Site: "TH"},
	{Platform: "shopee", Site: "TH"},
	{Platform: "pddkj", Site: "PDDKJ"},
}

type shopCandidateRequest struct {
	Platform       string `json:"platform"`
	Site           string `json:"site"`
	ExternalShopID string `json:"external_shop_id"`
	Restore        bool   `json:"restore"`
}

func shopKey(platform, site, externalID string) string {
	return strings.ToLower(strings.TrimSpace(platform)) + "\x00" + strings.ToLower(strings.TrimSpace(site)) + "\x00" + strings.TrimSpace(externalID)
}

func shopCandidateFromRemote(remote miaoshou.Shop, target shopSyncTarget, local map[string]db.ShopRow) map[string]any {
	platform, site := strings.TrimSpace(remote.Platform), strings.TrimSpace(remote.Site)
	if platform == "" { platform = target.Platform }
	if site == "" { site = target.Site }
	item := map[string]any{
		"platform": platform, "site": site, "external_shop_id": remote.ExternalID,
		"name": remote.Name, "auth_state": normalizeShopState(remote.Status),
		"auth_expires_at": remote.ExpiresAt, "last_auth_at": remote.LastAuthAt,
		"selected": false, "removed": false,
	}
	if row, ok := local[shopKey(platform, site, remote.ExternalID)]; ok {
		item["selected"] = row.RemovedAt == nil
		item["removed"] = row.RemovedAt != nil
		item["local_id"] = row.ID
		item["row_version"] = row.RowVersion
	}
	return item
}

func shopTargetsFromRequest(platform, site string) []shopSyncTarget {
	platform, site = strings.TrimSpace(platform), strings.TrimSpace(site)
	if platform == "" || strings.EqualFold(platform, "all") { return append([]shopSyncTarget(nil), defaultShopSyncTargets...) }
	if site == "" {
		for _, target := range defaultShopSyncTargets { if target.Platform == platform { return []shopSyncTarget{target} } }
	}
	return []shopSyncTarget{{Platform: platform, Site: site}}
}

func miaoshouCategoryTreeHandler(auth *identity.Service) gin.HandlerFunc {
	return func(c *gin.Context) {
		ctx, cancel := context.WithTimeout(c.Request.Context(), 30*time.Second)
		defer cancel()
		_, token, ok := strings.Cut(c.GetHeader("Authorization"), " ")
		if !ok || token == "" { fail(c, 401, "SESSION_EXPIRED", "会话无效或已过期", "refresh"); return }
		site := strings.TrimSpace(c.Query("site"))
		if site == "" { fail(c, 400, "INVALID_ARGUMENT", "站点参数无效", "correct"); return }
		var output any
		err := auth.Authorized(ctx, token, c.Writer.Header().Get("X-Request-ID"), "listCatalog", func(sc *identity.Scope) error {
			client, clientErr := miaoshouClient(ctx, sc)
			if clientErr != nil { return clientErr }
			data, callErr := client.GetCategoryTreeBySite(ctx, site)
			if callErr != nil { return callErr }
			return json.Unmarshal(data, &output)
		})
		if err == nil { c.JSON(http.StatusOK, output); return }
		writeMiaoshouReadError(c, err)
	}
}

func miaoshouMetadataHandler(auth *identity.Service) gin.HandlerFunc {
	return func(c *gin.Context) {
		ctx, cancel := context.WithTimeout(c.Request.Context(), 30*time.Second)
		defer cancel()
		_, token, ok := strings.Cut(c.GetHeader("Authorization"), " ")
		if !ok || token == "" { fail(c, 401, "SESSION_EXPIRED", "会话无效或已过期", "refresh"); return }
		cid, err := strconv.ParseInt(strings.TrimSpace(c.Query("cid")), 10, 64)
		if err != nil || cid <= 0 || strings.TrimSpace(c.Query("site")) == "" { fail(c, 400, "INVALID_ARGUMENT", "类目参数无效", "correct"); return }
		shopIDs := make([]int64, 0)
		for _, raw := range strings.Split(c.Query("shop_ids"), ",") {
			if strings.TrimSpace(raw) == "" { continue }
			id, parseErr := strconv.ParseInt(strings.TrimSpace(raw), 10, 64)
			if parseErr != nil || id <= 0 || len(shopIDs) >= 100 { fail(c, 400, "INVALID_ARGUMENT", "店铺编号无效", "correct"); return }
			shopIDs = append(shopIDs, id)
		}
		if len(shopIDs) == 0 { fail(c, 400, "INVALID_ARGUMENT", "至少提供一个妙手店铺编号", "correct"); return }
		var output any
		err = auth.Authorized(ctx, token, c.Writer.Header().Get("X-Request-ID"), "listCatalog", func(sc *identity.Scope) error {
			client, clientErr := miaoshouClient(ctx, sc)
			if clientErr != nil { return clientErr }
			data, callErr := client.GetCategoryMetadata(ctx, c.Query("site"), cid, shopIDs)
			if callErr != nil { return callErr }
			return json.Unmarshal(data, &output)
		})
		if err == nil { c.JSON(http.StatusOK, output); return }
		writeMiaoshouReadError(c, err)
	}
}

func miaoshouCollectBoxDetailHandler(auth *identity.Service) gin.HandlerFunc {
	return func(c *gin.Context) {
		ctx, cancel := context.WithTimeout(c.Request.Context(), 30*time.Second)
		defer cancel()
		_, token, ok := strings.Cut(c.GetHeader("Authorization"), " ")
		if !ok || token == "" { fail(c, 401, "SESSION_EXPIRED", "会话无效或已过期", "refresh"); return }
		detailID, detailErr := strconv.ParseInt(strings.TrimSpace(c.Param("detail_id")), 10, 64)
		shopID, shopErr := strconv.ParseInt(strings.TrimSpace(c.Param("shop_id")), 10, 64)
		if detailErr != nil || shopErr != nil || detailID <= 0 || shopID <= 0 { fail(c, 400, "INVALID_ARGUMENT", "采集箱详情编号无效", "correct"); return }
		var output any
		err := auth.Authorized(ctx, token, c.Writer.Header().Get("X-Request-ID"), "listCatalog", func(sc *identity.Scope) error {
			client, clientErr := miaoshouClient(ctx, sc)
			if clientErr != nil { return clientErr }
			data, callErr := client.GetShopCollectItemInfo(ctx, detailID, shopID)
			if callErr != nil { return callErr }
			return json.Unmarshal(data, &output)
		})
		if err == nil { c.JSON(http.StatusOK, output); return }
		writeMiaoshouReadError(c, err)
	}
}

func writeMiaoshouReadError(c *gin.Context, err error) {
	switch {
	case errors.Is(err, identity.ErrCredential): fail(c, 401, "SESSION_EXPIRED", "会话无效或已过期", "refresh")
	case errors.Is(err, identity.ErrDenied): fail(c, 403, "FORBIDDEN", "当前账号不能读取妙手资料", "contact_admin")
	case errors.Is(err, ErrMiaoshouNotConfigured): fail(c, 409, "MIAOSHOU_NOT_CONFIGURED", "请先配置妙手 AppKey 和 AppSecret", "settings")
	case errors.Is(err, miaoshou.ErrUnavailable): fail(c, 503, "MIAOSHOU_UNAVAILABLE", "妙手只读接口暂不可用", "wait")
	default: fail(c, 502, "MIAOSHOU_READ_FAILED", "妙手只读接口返回异常", "reconcile")
	}
}

func shopHandler(auth *identity.Service, op string) gin.HandlerFunc {
	return func(c *gin.Context) {
		ctx, cancel := context.WithTimeout(c.Request.Context(), 20*time.Second)
		defer cancel()
		_, token, ok := strings.Cut(c.GetHeader("Authorization"), " ")
		if !ok || token == "" { fail(c,401,"SESSION_EXPIRED","会话无效或已过期","refresh"); return }
		permission := "listCatalog"
		if op != "list" && op != "candidates" { permission = "manageCatalog" }
		var output any
		err := auth.Authorized(ctx, token, c.Writer.Header().Get("X-Request-ID"), permission, func(sc *identity.Scope) error {
			org := sc.OrganizationID()
			switch op {
			case "list":
				rows, err := sc.Queries().ListShops(ctx, org, c.Query("keyword"), c.Query("include_removed")=="true")
				if err != nil { return err }
				items := make([]map[string]any,0,len(rows)); for _, row := range rows { items=append(items,db.ShopFromRow(row)) }; output=items; return nil
			case "candidates", "sync":
				var in struct { Platform string `json:"platform"`; Site string `json:"site"` }
				if c.Request.Method == http.MethodPost && decodeAssetJSON(c,&in)!=nil { return identity.ErrInput }
				client, clientErr := miaoshouClient(ctx, sc); if clientErr != nil { return clientErr }
				rows, err := sc.Queries().ListShops(ctx, org, "", true); if err != nil { return err }
				local := make(map[string]db.ShopRow, len(rows)); for _, row := range rows { local[shopKey(row.Platform,row.Site,row.ExternalShopID)] = row }
				candidates := make([]map[string]any, 0)
				refreshed, targetCount := 0, 0
				var lastRemoteErr error
				warnings := make([]string, 0)
				syncResults := make([]shopSyncResult, 0, len(shopTargetsFromRequest(in.Platform, in.Site)))
				integrationRows, err := sc.Queries().ListIntegrationCredentials(ctx, pgUUID(org)); if err != nil { return err }
				var integration db.IntegrationCredentialRow
				for _, row := range integrationRows { if row.Provider == "miaoshou" && row.State == "active" { integration = row; break } }
				if integration.ID == (pgtype.UUID{}) { return ErrMiaoshouNotConfigured }
				integrationID := uuid.UUID(integration.ID.Bytes)
				for _, target := range shopTargetsFromRequest(in.Platform,in.Site) {
					remote, callErr := client.ListShops(ctx, target.Platform, target.Site); if callErr != nil { lastRemoteErr = callErr; warnings = append(warnings, target.Platform+" "+target.Site+" 暂时无法读取"); continue }
					targetCount++
					result := shopSyncResult{Platform: target.Platform, Site: target.Site, Returned: len(remote)}
					if len(remote) == 0 {
						warnings = append(warnings, target.Platform+" "+target.Site+" 返回 0 家，已保留本地授权状态")
					}
					// 同一轮同步使用同一个时间戳，保证本轮返回的店铺写入时间一致。
					syncedAt := time.Now().UTC()
					selected := make([]db.SyncedShop, 0, len(remote))
					for _, item := range remote {
						platform, site := strings.TrimSpace(item.Platform), strings.TrimSpace(item.Site); if platform == "" { platform = target.Platform }; if site == "" { site = target.Site }
						if _, ok := local[shopKey(platform,site,item.ExternalID)]; ok {
							selected = append(selected, db.SyncedShop{IntegrationID: integrationID, Platform: platform, Site: site, ExternalID: item.ExternalID, Name: item.Name, AuthState: normalizeShopState(item.Status), AuthExpiresAt: item.ExpiresAt, LastSyncedAt: timePtr(syncedAt)})
						}
						candidates = append(candidates, shopCandidateFromRemote(item,target,local))
					}
					if len(selected) > 0 { n, upsertErr := sc.Queries().UpsertSyncedShops(ctx,org,selected); if upsertErr != nil { return upsertErr }; refreshed += n; result.Refreshed = n }
					// 妙手接口没有返回完整性标志，空列表和部分列表都不能证明远端撤销了
					// 历史店铺。自动同步只更新明确返回的店铺，保留未返回店铺的原状态。
					syncResults = append(syncResults, result)
				}
				if targetCount == 0 && lastRemoteErr != nil { return lastRemoteErr }
				output = gin.H{"candidates": candidates, "count": len(candidates), "refreshed": refreshed, "targets": targetCount, "warnings": warnings, "sync_results": syncResults, "synced_at": time.Now()}
				return sc.Audit(ctx,"shop.sync","shop",integrationID,nil)
			case "select":
				var in struct { Items []shopCandidateRequest `json:"items"` }
				if decodeAssetJSON(c,&in)!=nil || len(in.Items)==0 || len(in.Items)>100 { return identity.ErrInput }
				client, clientErr := miaoshouClient(ctx, sc); if clientErr != nil { return clientErr }
				integrationRows, err := sc.Queries().ListIntegrationCredentials(ctx, pgUUID(org)); if err != nil { return err }
				var integration db.IntegrationCredentialRow
				for _, row := range integrationRows { if row.Provider == "miaoshou" && row.State == "active" { integration = row; break } }
				if integration.ID == (pgtype.UUID{}) { return ErrMiaoshouNotConfigured }
				integrationID := uuid.UUID(integration.ID.Bytes)
				remoteByKey := make(map[string]miaoshou.Shop)
				for _, item := range in.Items { if strings.TrimSpace(item.Platform)=="" || strings.TrimSpace(item.Site)=="" || strings.TrimSpace(item.ExternalShopID)=="" { return identity.ErrInput } }
				seenTargets := make(map[string]bool)
				for _, item := range in.Items { key := strings.ToLower(strings.TrimSpace(item.Platform))+"\x00"+strings.ToLower(strings.TrimSpace(item.Site)); if seenTargets[key] { continue }; seenTargets[key] = true; remote, callErr := client.ListShops(ctx,item.Platform,item.Site); if callErr != nil { return callErr }; for _, candidate := range remote { platform,site:=candidate.Platform,candidate.Site; if platform=="" {platform=item.Platform}; if site=="" {site=item.Site}; remoteByKey[shopKey(platform,site,candidate.ExternalID)] = candidate } }
				selected := make([]db.SyncedShop,0,len(in.Items)); restores := make([]uuid.UUID,0)
				for _, item := range in.Items { key:=shopKey(item.Platform,item.Site,item.ExternalShopID); remote, ok:=remoteByKey[key]; if !ok { return identity.ErrInput }; authState:=normalizeShopState(remote.Status); selected=append(selected,db.SyncedShop{IntegrationID:integrationID,Platform:item.Platform,Site:item.Site,ExternalID:item.ExternalShopID,Name:remote.Name,AuthState:authState,AuthExpiresAt:remote.ExpiresAt,LastSyncedAt:timePtr(time.Now())}); if item.Restore { rows, listErr:=sc.Queries().ListShops(ctx,org,"",true); if listErr!=nil{return listErr}; for _, row:=range rows { if shopKey(row.Platform,row.Site,row.ExternalShopID)==key { restores=append(restores,row.ID); break } } } }
				count, err := sc.Queries().UpsertSyncedShops(ctx,org,selected); if err != nil { return err }
				for _, id := range restores { if _, err = sc.Queries().RestoreShop(ctx,org,id); err != nil { return err } }
				output=gin.H{"count":count,"restored":len(restores)}; return sc.Audit(ctx,"shop.select","shop",integrationID,nil)
			case "create":
				var in shopWrite
				if decodeAssetJSON(c,&in)!=nil || !validShopWrite(in) { return identity.ErrInput }
				row, err := sc.Queries().CreateShop(ctx, db.ShopWriteParams{OrgID:org,Platform:in.Platform,Site:in.Site,ExternalShopID:in.ExternalShopID,Name:in.Name})
				if err != nil { return err }
				output=db.ShopFromRow(row); return sc.Audit(ctx,"shop.create","shop",row.ID,nil)
			case "update":
				id, err := uuid.Parse(c.Param("id")); if err != nil || id==uuid.Nil { return identity.ErrInput }
				var in shopWrite; if decodeAssetJSON(c,&in)!=nil || strings.TrimSpace(in.Name)=="" || in.Enabled==nil || in.RowVersion<1 { return identity.ErrInput }
				row, err := sc.Queries().UpdateShop(ctx,org,id,in.Name,*in.Enabled,in.RowVersion); if err != nil { return err }
				output=db.ShopFromRow(row); return sc.Audit(ctx,"shop.update","shop",row.ID,nil)
			case "delete":
				id, err := uuid.Parse(c.Param("id")); if err != nil || id==uuid.Nil { return identity.ErrInput }
				if err=sc.Queries().ArchiveShop(ctx,org,id,sc.Account().Member); err != nil { return err }
				output=gin.H{"id":id,"removed":true}; return sc.Audit(ctx,"shop.archive","shop",id,nil)
			case "restore":
				id, err := uuid.Parse(c.Param("id")); if err != nil || id == uuid.Nil { return identity.ErrInput }
				row, err := sc.Queries().RestoreShop(ctx,org,id); if err != nil { return err }
				output=db.ShopFromRow(row); return sc.Audit(ctx,"shop.restore","shop",id,nil)
			}
			return identity.ErrInput
		})
		switch {
		case err==nil: c.JSON(http.StatusOK,output)
		case errors.Is(err,identity.ErrInput): fail(c,400,"INVALID_ARGUMENT","店铺参数无效","correct")
		case errors.Is(err,identity.ErrDenied): fail(c,403,"FORBIDDEN","没有店铺管理权限","contact_admin")
		case errors.Is(err,identity.ErrCredential): fail(c,401,"SESSION_EXPIRED","会话无效或已过期","refresh")
		case errors.Is(err,db.ErrShopConflict): fail(c,409,"SHOP_CONFLICT","店铺已存在或状态已变化","refresh")
		case errors.Is(err,ErrMiaoshouNotConfigured): fail(c,409,"MIAOSHOU_NOT_CONFIGURED","请先配置妙手 AppKey 和 AppSecret","settings")
		case errors.Is(err,miaoshou.ErrUnavailable): fail(c,503,"MIAOSHOU_UNAVAILABLE","妙手店铺接口暂不可用，请检查授权、签名和网络","wait")
		case errors.Is(err,pgx.ErrNoRows): fail(c,404,"NOT_FOUND","店铺不存在或已删除","refresh")
		default: fail(c,503,"SHOP_UNAVAILABLE","店铺服务暂不可用","wait")
		}
	}
}

var ErrMiaoshouNotConfigured = errors.New("妙手凭据未配置")
func timePtr(v time.Time)*time.Time{return &v}
func normalizeShopState(value string) string { switch strings.ToLower(strings.TrimSpace(value)) { case "active","normal","enabled","valid","1": return "active"; case "expired","expire": return "expired"; case "revoked","disabled","off","0": return "revoked"; default: return "unknown" } }

func validShopWrite(in shopWrite) bool {
	return len(strings.TrimSpace(in.Platform))>0 && len(in.Platform)<=40 && len(strings.TrimSpace(in.Site))>0 && len(in.Site)<=40 &&
		len(strings.TrimSpace(in.ExternalShopID))>0 && len(in.ExternalShopID)<=160 && len(strings.TrimSpace(in.Name))>0 && len(in.Name)<=120
}

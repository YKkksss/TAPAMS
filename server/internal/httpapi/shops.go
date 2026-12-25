package httpapi

import (
	"context"
	"errors"
	"net/http"
	"os"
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
	r.POST("/api/v1/shops", shopHandler(service, "create"))
	r.PUT("/api/v1/shops/:id", shopHandler(service, "update"))
	r.DELETE("/api/v1/shops/:id", shopHandler(service, "delete"))
	r.POST("/api/v1/shops/sync", shopHandler(service, "sync"))
	r.GET("/api/v1/miaoshou/category-tree", miaoshouCategoryTreeHandler(service))
	r.GET("/api/v1/miaoshou/category-metadata", miaoshouMetadataHandler(service))
	r.GET("/api/v1/miaoshou/collect-box/:detail_id/shop/:shop_id", miaoshouCollectBoxDetailHandler(service))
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
		if op != "list" { permission = "manageCatalog" }
		var output any
		err := auth.Authorized(ctx, token, c.Writer.Header().Get("X-Request-ID"), permission, func(sc *identity.Scope) error {
			org := sc.OrganizationID()
			switch op {
			case "list":
				rows, err := sc.Queries().ListShops(ctx, org, c.Query("keyword"), c.Query("include_removed")=="true")
				if err != nil { return err }
				items := make([]map[string]any,0,len(rows)); for _, row := range rows { items=append(items,db.ShopFromRow(row)) }; output=items; return nil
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
			case "sync":
				var in struct { Platform string `json:"platform"`; Site string `json:"site"` }
				if decodeAssetJSON(c,&in)!=nil { return identity.ErrInput }
				if strings.TrimSpace(in.Platform)=="" { in.Platform="pddkj" }; if strings.TrimSpace(in.Site)=="" { in.Site="PDDKJ" }
				vault, e:=newCredentialVault(os.Getenv("TAPAMS_CREDENTIAL_KEY")); if e!=nil { return e }
				rows,e:=sc.Queries().ListIntegrationCredentials(ctx,pgUUID(org)); if e!=nil{return e}; var integration db.IntegrationCredentialRow
				for _, row:=range rows { if row.Provider=="miaoshou" && row.State=="active" { integration=row;break } }
				if integration.ID== (pgtype.UUID{}) || len(integration.CredentialCiphertext)==0 { return ErrMiaoshouNotConfigured }
				fields,e:=vault.open(integration.CredentialCiphertext); if e!=nil{return e}
				client:=miaoshou.Client{AppKey:fields["app_key"],AppSecret:fields["app_secret"]}
				remote,e:=client.ListShops(ctx,in.Platform,in.Site); if e!=nil{return e}
				integrationUUID:=uuid.UUID(integration.ID.Bytes)
				syncedAt:=time.Now()
				items:=make([]db.SyncedShop,0,len(remote)); for _, shop:=range remote { items=append(items,db.SyncedShop{IntegrationID:integrationUUID,Platform:in.Platform,Site:in.Site,ExternalID:shop.ExternalID,Name:shop.Name,AuthState:normalizeShopState(shop.Status),AuthExpiresAt:shop.ExpiresAt,LastSyncedAt:timePtr(syncedAt)}) }
				count,e:=sc.Queries().UpsertSyncedShops(ctx,org,items); if e!=nil{return e}
				if e=sc.Queries().MarkMissingSyncedShops(ctx,org,integrationUUID,in.Platform,in.Site,syncedAt); e!=nil{return e}
				output=gin.H{"count":count,"platform":in.Platform,"site":in.Site}; return sc.Audit(ctx,"shop.sync","shop",integrationUUID,nil)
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

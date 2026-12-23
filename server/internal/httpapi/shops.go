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

	"tapams/server/internal/db"
	"tapams/server/internal/identity"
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
			}
			return identity.ErrInput
		})
		switch {
		case err==nil: c.JSON(http.StatusOK,output)
		case errors.Is(err,identity.ErrInput): fail(c,400,"INVALID_ARGUMENT","店铺参数无效","correct")
		case errors.Is(err,identity.ErrDenied): fail(c,403,"FORBIDDEN","没有店铺管理权限","contact_admin")
		case errors.Is(err,identity.ErrCredential): fail(c,401,"SESSION_EXPIRED","会话无效或已过期","refresh")
		case errors.Is(err,db.ErrShopConflict): fail(c,409,"SHOP_CONFLICT","店铺已存在或状态已变化","refresh")
		case errors.Is(err,pgx.ErrNoRows): fail(c,404,"NOT_FOUND","店铺不存在或已删除","refresh")
		default: fail(c,503,"SHOP_UNAVAILABLE","店铺服务暂不可用","wait")
		}
	}
}

func validShopWrite(in shopWrite) bool {
	return len(strings.TrimSpace(in.Platform))>0 && len(in.Platform)<=40 && len(strings.TrimSpace(in.Site))>0 && len(in.Site)<=40 &&
		len(strings.TrimSpace(in.ExternalShopID))>0 && len(in.ExternalShopID)<=160 && len(strings.TrimSpace(in.Name))>0 && len(in.Name)<=120
}

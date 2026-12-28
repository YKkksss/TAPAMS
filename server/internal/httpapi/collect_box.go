package httpapi

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"

	"tapams/server/internal/assets"
	"tapams/server/internal/db"
	"tapams/server/internal/identity"
	"tapams/server/internal/miaoshou"
)

type collectBoxCreateInput struct {
	DraftID string          `json:"draft_id"`
	ShopIDs []string        `json:"shop_ids"`
	Config  json.RawMessage `json:"config"`
}

// collectBoxConfig 使用妙手字段名保存“已核对的发布配置”。
// 不在服务端猜测类目属性 ID、SKU 属性值 ID 或仓库 ID；缺少这些值时预检直接阻断。
type collectBoxConfig struct {
	Title                    string                                `json:"title,omitempty"`
	Notes                    string                                `json:"notes,omitempty"`
	BrandID                  string                                `json:"brandId,omitempty"`
	Weight                   float64                               `json:"weight,omitempty"`
	PackageLength            float64                               `json:"packageLength"`
	PackageWidth             float64                               `json:"packageWidth"`
	PackageHeight            float64                               `json:"packageHeight"`
	MainImgVideoURL          string                                `json:"mainImgVideoUrl,omitempty"`
	IsCODOpen                string                                `json:"isCodOpen,omitempty"`
	CID                      string                                `json:"cid"`
	EditModel                string                                `json:"editModel,omitempty"`
	Version                  string                                `json:"version,omitempty"`
	SizeChartType            string                                `json:"sizeChartType,omitempty"`
	SizeChart                string                                `json:"sizeChart,omitempty"`
	DeliveryOptionSetType    string                                `json:"deliveryOptionSetType,omitempty"`
	SKUMap                   map[string]miaoshou.CollectBoxSKU     `json:"skuMap"`
	SKUPropertyList          []miaoshou.CollectBoxSKUProperty      `json:"skuPropertyList"`
	ProductAttributes        []miaoshou.CollectBoxProductAttribute `json:"productAttributes"`
	CollectBoxDetailShopList []miaoshou.CollectBoxDetailShop       `json:"collectBoxDetailShopList,omitempty"`
	SKUImageColorByValue     map[string]string                     `json:"skuImageColorByValue,omitempty"`
}

type collectDraftImage struct {
	AssetID   uuid.UUID `json:"asset_id"`
	Kind      string    `json:"kind"`
	ColorCode string    `json:"color_code"`
}

type collectDraftSnapshot struct {
	ID          uuid.UUID           `json:"id"`
	Title       string              `json:"title_th"`
	Description string              `json:"description_th"`
	Images      []collectDraftImage `json:"images"`
	Base        struct {
		Style struct {
			WeightG    int32           `json:"weight_g"`
			Attributes json.RawMessage `json:"attributes"`
		} `json:"style"`
	} `json:"base"`
}

func registerCollectBoxRoutes(r *gin.Engine, auth *identity.Service, assetService *assets.Service) {
	// 旧的原始配置入口不接受客户端直接写入；发布稿必须经过逐店预检和二次确认，
	// 统一由 /publication-drafts/collect-one 组装、创建并发布，避免绕过版本和资产校验。
	r.POST("/api/v1/publications/collect-box", func(c *gin.Context) {
		fail(c, http.StatusForbidden, "PREVIEW_ONLY", "请从商品发布稿完成逐店预检后提交", "correct")
	})
	r.GET("/api/v1/collect-box-items", collectBoxListHandler(auth))
	r.POST("/api/v1/collect-box-items/confirm-absent", confirmCollectAbsent(auth))
	r.POST("/api/v1/collect-box-items/publish-result", collectPublishResultHandler(auth))
}

func collectBoxCreateHandler(auth *identity.Service, assetService *assets.Service) gin.HandlerFunc {
	return func(c *gin.Context) {
		ctx, cancel := context.WithTimeout(c.Request.Context(), 90*time.Second)
		defer cancel()
		var input collectBoxCreateInput
		if decodeLimitedJSON(c, &input, 512<<10) != nil {
			fail(c, http.StatusBadRequest, "INVALID_ARGUMENT", "采集箱创建参数无效", "correct")
			return
		}
		draftID, err := uuid.Parse(input.DraftID)
		if err != nil || draftID == uuid.Nil || len(input.ShopIDs) == 0 || len(input.ShopIDs) > 100 {
			fail(c, http.StatusBadRequest, "INVALID_ARGUMENT", "请至少选择一家店铺和一个有效发布稿", "correct")
			return
		}
		if assetService == nil {
			fail(c, http.StatusServiceUnavailable, "ASSET_UNAVAILABLE", "图片服务未配置，无法为妙手提供可访问图片", "wait")
			return
		}
		_, token, _ := strings.Cut(c.GetHeader("Authorization"), " ")
		var output []map[string]any
		err = auth.Authorized(ctx, token, c.Writer.Header().Get("X-Request-ID"), "authorizeSubmission", func(sc *identity.Scope) error {
			return createCollectBoxItems(ctx, sc, assetService, draftID, input.ShopIDs, input.Config, &output)
		})
		if err == nil {
			c.JSON(http.StatusAccepted, gin.H{"items": output, "count": len(output)})
			return
		}
		writeCollectBoxError(c, err)
	}
}
func collectBoxListHandler(auth *identity.Service) gin.HandlerFunc {
	return func(c *gin.Context) {
		ctx, cancel := context.WithTimeout(c.Request.Context(), 15*time.Second)
		defer cancel()
		_, token, _ := strings.Cut(c.GetHeader("Authorization"), " ")
		var draftID *uuid.UUID
		if raw := strings.TrimSpace(c.Query("draft_id")); raw != "" {
			id, err := uuid.Parse(raw)
			if err != nil || id == uuid.Nil {
				fail(c, http.StatusBadRequest, "INVALID_ARGUMENT", "发布稿编号无效", "correct")
				return
			}
			draftID = &id
		}
		var items []db.CollectBoxItem
		var account identity.Account
		err := auth.Authorized(ctx, token, c.Writer.Header().Get("X-Request-ID"), "listCatalog", func(sc *identity.Scope) error {
			account = sc.Account()
			var err error
			items, err = sc.Queries().ListCollectBoxItems(ctx, sc.OrganizationID(), draftID)
			return err
		})
		if err != nil {
			writeCollectBoxError(c, err)
			return
		}
		result := make([]map[string]any, 0, len(items))
		for _, item := range items {
			row := collectBoxItemMap(item)
			group, _ := recoverableCollect(item, account)
			row["can_confirm_absent"] = group != ""
			result = append(result, row)
		}
		c.JSON(http.StatusOK, gin.H{"items": result})
	}
}

func createCollectBoxItems(ctx context.Context, sc *identity.Scope, assetService *assets.Service, draftID uuid.UUID, rawShopIDs []string, rawConfig json.RawMessage, output *[]map[string]any) error {
	draft, err := findCollectDraft(ctx, sc, draftID)
	if err != nil {
		return err
	}
	config := collectBoxConfig{}
	if len(rawConfig) > 0 && string(rawConfig) != "null" {
		if err := json.Unmarshal(rawConfig, &config); err != nil {
			return identity.ErrInput
		}
	}
	if err := validateCollectBoxConfig(config); err != nil {
		return err
	}
	shops, err := sc.Queries().ListShops(ctx, sc.OrganizationID(), "", false)
	if err != nil {
		return err
	}
	client, err := miaoshouClient(ctx, sc)
	if err != nil {
		return err
	}
	type target struct {
		shop   db.ShopRow
		id     int64
		config collectBoxConfig
	}
	targets := make([]target, 0, len(rawShopIDs))
	seen := map[int64]bool{}
	// 对全部目标先做本地校验，避免前一家已创建、后一家才发现仓库配置错误。
	for _, rawShopID := range rawShopIDs {
		shopID, parseErr := uuid.Parse(rawShopID)
		if parseErr != nil || shopID == uuid.Nil {
			return identity.ErrInput
		}
		var shop db.ShopRow
		for _, row := range shops {
			if row.ID == shopID {
				shop = row
				break
			}
		}
		id, parseErr := strconv.ParseInt(shop.ExternalShopID, 10, 64)
		q := tkQuery{site: "TH", shops: []int64{id}}
		if parseErr != nil || id <= 0 || seen[id] || !q.allowed([]db.ShopRow{shop}) {
			return db.ErrShopConflict
		}
		seen[id] = true
		single, err := configForShop(config, id)
		if err != nil {
			return err
		}
		targets = append(targets, target{shop, id, single})
	}
	var firstError error
	for _, target := range targets {
		item, itemErr := buildCollectBoxItem(ctx, sc, assetService, client, draftID, target.shop, target.id, draft, target.config)
		if item != nil {
			*output = append(*output, item)
		}
		if itemErr != nil && firstError == nil {
			firstError = itemErr
		}
	}
	if len(*output) == 0 && firstError != nil {
		return firstError
	}
	return nil
}

func configForShop(config collectBoxConfig, id int64) (collectBoxConfig, error) {
	if len(config.CollectBoxDetailShopList) > 0 {
		found := false
		for _, s := range config.CollectBoxDetailShopList {
			if s.ShopID == id && strings.EqualFold(s.Site, "TH") {
				config.CollectBoxDetailShopList = []miaoshou.CollectBoxDetailShop{s}
				config.BrandID = s.BrandID
				found = true
				break
			}
		}
		if !found {
			return collectBoxConfig{}, identity.ErrInput
		}
	}
	skus := make(map[string]miaoshou.CollectBoxSKU, len(config.SKUMap))
	key := strconv.FormatInt(id, 10)
	for code, sku := range config.SKUMap {
		if len(sku.ShopIDToWarehouseIDAndStockMap) > 0 {
			stock := sku.ShopIDToWarehouseIDAndStockMap[key]
			if len(stock) == 0 {
				return collectBoxConfig{}, identity.ErrInput
			}
			sku.ShopIDToWarehouseIDAndStockMap = map[string]map[string]string{key: stock}
		}
		skus[code] = sku
	}
	config.SKUMap = skus
	return config, nil
}

func buildCollectBoxItem(ctx context.Context, sc *identity.Scope, assetService *assets.Service, client miaoshou.Client, draftID uuid.UUID, shop db.ShopRow, externalShopID int64, draft collectDraftSnapshot, config collectBoxConfig) (map[string]any, error) {
	imgURLs, skuImageURLs, err := collectDraftAssetURLs(ctx, sc, assetService, draft.Images)
	if err != nil {
		return nil, err
	}
	itemDetail := miaoshou.CollectBoxItemDetail{
		Title:                    config.Title,
		Notes:                    config.Notes,
		ImgURLs:                  imgURLs,
		BrandID:                  config.BrandID,
		Weight:                   config.Weight,
		PackageLength:            config.PackageLength,
		PackageWidth:             config.PackageWidth,
		PackageHeight:            config.PackageHeight,
		MainImgVideoURL:          config.MainImgVideoURL,
		IsCODOpen:                config.IsCODOpen,
		CID:                      config.CID,
		EditModel:                config.EditModel,
		Version:                  config.Version,
		ShopID:                   externalShopID,
		SizeChartType:            config.SizeChartType,
		SizeChart:                config.SizeChart,
		DeliveryOptionSetType:    config.DeliveryOptionSetType,
		SKUMap:                   config.SKUMap,
		SKUPropertyList:          config.SKUPropertyList,
		ProductAttributes:        config.ProductAttributes,
		CollectBoxDetailShopList: config.CollectBoxDetailShopList,
	}
	if itemDetail.Title == "" {
		itemDetail.Title = draft.Title
	}
	if itemDetail.Notes == "" {
		itemDetail.Notes = draft.Description
	}
	if itemDetail.Weight <= 0 && draft.Base.Style.WeightG > 0 {
		itemDetail.Weight = float64(draft.Base.Style.WeightG) / 1000
	}
	if len(itemDetail.CollectBoxDetailShopList) == 0 {
		itemDetail.CollectBoxDetailShopList = []miaoshou.CollectBoxDetailShop{{ShopID: externalShopID, Site: shop.Site}}
	}
	for i := range itemDetail.SKUPropertyList {
		for j := range itemDetail.SKUPropertyList[i].AttrValueList {
			value := &itemDetail.SKUPropertyList[i].AttrValueList[j]
			if value.ImgURL == "" {
				colorCode := config.SKUImageColorByValue[value.AttrValueID]
				if colorCode == "" {
					colorCode = value.AttrValueID
				}
				if url := skuImageURLs[colorCode]; url != "" {
					value.ImgURL = url
				}
			}
		}
	}
	if err := validateCollectBoxItemDetail(itemDetail); err != nil {
		return nil, err
	}
	// 快照包含完整的已核对配置和素材资产身份。预签名 URL 可能随时间变化，不能参与幂等哈希；
	// 由资产 UUID 和配置内容决定同一稿件/店铺是否是同一次创建请求。
	snapshot, _ := json.Marshal(map[string]any{
		"draft_id":         draftID,
		"shop_id":          shop.ID,
		"external_shop_id": externalShopID,
		"title":            itemDetail.Title,
		"notes":            itemDetail.Notes,
		"config":           config,
		"asset_images":     draft.Images,
	})
	hash := sha256.Sum256(snapshot)
	requestKey := "collect-box:" + draftID.String() + ":" + shop.ID.String() + ":" + hex.EncodeToString(hash[:])
	record, reused, err := sc.Queries().BeginCollectBoxItem(ctx, sc.OrganizationID(), sc.Account().Member, draftID, shop.ID, requestKey, hash[:], snapshot)
	if err != nil {
		return nil, err
	}
	if reused {
		return collectBoxItemMap(record), nil
	}
	detailID, callErr := client.CreateCollectBoxProduct(ctx, miaoshou.CollectBoxCreateRequest{ShopIDs: []int64{externalShopID}, ItemDetail: itemDetail})
	if callErr != nil {
		state := "uncertain"
		if strings.Contains(callErr.Error(), "接口返回错误") {
			state = "failed"
		}
		_ = sc.Queries().FailCollectBoxItem(ctx, sc.OrganizationID(), record.ID, state, "妙手创建采集箱失败", []byte(`{"error":"upstream"}`))
		return collectBoxItemMap(db.CollectBoxItem{ID: record.ID, DraftID: draftID, ShopID: shop.ID, State: state, LastError: "妙手创建采集箱失败"}), callErr
	}
	response, _ := json.Marshal(map[string]any{"detail_id": strconv.FormatInt(detailID, 10)})
	if err := sc.Queries().FinishCollectBoxItem(ctx, sc.OrganizationID(), record.ID, strconv.FormatInt(detailID, 10), response); err != nil {
		return nil, err
	}
	record.State, record.DetailID, record.ResponseSnapshot = "created", strconv.FormatInt(detailID, 10), response
	return collectBoxItemMap(record), nil
}

func findCollectDraft(ctx context.Context, sc *identity.Scope, draftID uuid.UUID) (collectDraftSnapshot, error) {
	rows, err := sc.Queries().Drafts(ctx, sc.OrganizationID())
	if err != nil {
		return collectDraftSnapshot{}, err
	}
	for _, raw := range rows {
		var draft collectDraftSnapshot
		if json.Unmarshal(raw, &draft) == nil && draft.ID == draftID {
			return draft, nil
		}
	}
	return collectDraftSnapshot{}, fmt.Errorf("发布稿不存在: %w", identity.ErrInput)
}

func collectDraftAssetURLs(ctx context.Context, sc *identity.Scope, assetService *assets.Service, images []collectDraftImage) ([]string, map[string]string, error) {
	urls := make([]string, 0, len(images))
	skuURLs := make(map[string]string)
	seen := make(map[string]bool)
	for _, image := range images {
		if image.AssetID == uuid.Nil {
			return nil, nil, identity.ErrInput
		}
		if image.Kind != "main" && image.Kind != "detail" && image.Kind != "sku" {
			continue
		}
		url, _, err := assetService.Download(ctx, sc, image.AssetID)
		if err != nil {
			return nil, nil, err
		}
		if image.Kind == "sku" {
			if image.ColorCode != "" && skuURLs[image.ColorCode] == "" {
				skuURLs[image.ColorCode] = url
			}
			continue
		}
		if !seen[url] && len(urls) < 15 {
			urls = append(urls, url)
			seen[url] = true
		}
	}
	return urls, skuURLs, nil
}

func validateCollectBoxConfig(config collectBoxConfig) error {
	if config.PackageLength < 1 || config.PackageWidth < 1 || config.PackageHeight < 1 || strings.TrimSpace(config.CID) == "" || len(config.SKUMap) == 0 || len(config.SKUPropertyList) == 0 {
		return fmt.Errorf("妙手采集箱配置缺少包装尺寸、CID、SKU 属性或 SKU 映射: %w", identity.ErrInput)
	}
	return nil
}

func validateCollectBoxItemDetail(item miaoshou.CollectBoxItemDetail) error {
	if len([]rune(strings.TrimSpace(item.Title))) < 25 || len([]rune(item.Title)) > 255 || strings.TrimSpace(item.Notes) == "" || len(item.ImgURLs) == 0 || len(item.ImgURLs) > 15 || item.Weight < 0.001 || item.Weight > 100 || item.PackageLength < 1 || item.PackageWidth < 1 || item.PackageHeight < 1 || strings.TrimSpace(item.CID) == "" || len(item.SKUMap) == 0 || len(item.SKUPropertyList) == 0 {
		return fmt.Errorf("妙手采集箱必填字段未完整准备: %w", identity.ErrInput)
	}
	return nil
}

func miaoshouClient(ctx context.Context, sc *identity.Scope) (miaoshou.Client, error) {
	vault, err := newCredentialVault(os.Getenv("TAPAMS_CREDENTIAL_KEY"))
	if err != nil {
		return miaoshou.Client{}, err
	}
	rows, err := sc.Queries().ListIntegrationCredentials(ctx, pgtype.UUID{Bytes: sc.OrganizationID(), Valid: true})
	if err != nil {
		return miaoshou.Client{}, err
	}
	for _, row := range rows {
		if row.Provider != "miaoshou" || row.State != "active" || len(row.CredentialCiphertext) == 0 {
			continue
		}
		fields, openErr := vault.open(row.CredentialCiphertext)
		if openErr != nil {
			return miaoshou.Client{}, openErr
		}
		return miaoshou.Client{AppKey: fields["app_key"], AppSecret: fields["app_secret"], BaseURL: fields["base_url"]}, nil
	}
	return miaoshou.Client{}, ErrMiaoshouNotConfigured
}

func collectBoxItemMap(item db.CollectBoxItem) map[string]any {
	var job struct {
		ID      string `json:"job_id"`
		Publish bool   `json:"publish"`
	}
	_ = json.Unmarshal(item.RequestSnapshot, &job)
	var receipt struct {
		Phase           string      `json:"phase"`
		Done            int         `json:"image_done"`
		Total           int         `json:"image_total"`
		Reused          int         `json:"reused"`
		Code            string      `json:"error_code"`
		Shops           []uuid.UUID `json:"shop_ids"`
		ConfirmedAbsent bool        `json:"confirmed_absent"`

		Verified      bool   `json:"verified"`
		Published     bool   `json:"published"`
		PublishError  string `json:"publish_error"`
		PublishStatus string `json:"publish_status"`
		Message       string `json:"message"`
	}
	decoded := json.Unmarshal(item.ResponseSnapshot, &receipt) == nil
	if receipt.Shops == nil {
		receipt.Shops = []uuid.UUID{}
	}
	verified := item.State == "created" && decoded && receipt.Verified
	if item.State == "submitting" && receipt.Phase == "" && job.ID != "" {
		receipt.Phase = "queued"
	}
	if receipt.ConfirmedAbsent && item.State == "failed" {
		receipt.Phase, receipt.Message = "confirmed_absent", item.LastError
	}
	return map[string]any{"print_code": item.PrintCode, "shop_name": item.ShopName, "job_id": job.ID, "publish_requested": job.Publish, "phase": receipt.Phase, "image_done": receipt.Done, "image_total": receipt.Total, "reused": receipt.Reused, "error_code": receipt.Code, "shop_ids": receipt.Shops, "verified": verified, "published": receipt.Published, "publish_error": receipt.PublishError, "publish_status": receipt.PublishStatus, "message": receipt.Message, "id": item.ID, "draft_id": item.DraftID, "shop_id": item.ShopID, "state": item.State, "detail_id": item.DetailID, "last_error": item.LastError, "created_at": item.CreatedAt, "updated_at": item.UpdatedAt, "row_version": item.RowVersion}
}

func writeCollectBoxError(c *gin.Context, err error) {
	switch {
	case errors.Is(err, identity.ErrInput):
		fail(c, http.StatusBadRequest, "INVALID_ARGUMENT", "采集箱字段或店铺参数无效", "correct")
	case errors.Is(err, identity.ErrDenied):
		fail(c, http.StatusForbidden, "FORBIDDEN", "当前账号不能创建采集箱商品", "contact_admin")
	case errors.Is(err, ErrMiaoshouNotConfigured):
		fail(c, http.StatusConflict, "MIAOSHOU_NOT_CONFIGURED", "请先配置妙手 AppKey 和 AppSecret", "settings")
	case errors.Is(err, db.ErrShopConflict):
		fail(c, http.StatusConflict, "SHOP_CONFLICT", "目标店铺未授权或已移除", "refresh")
	case errors.Is(err, miaoshou.ErrUnavailable):
		fail(c, http.StatusServiceUnavailable, "MIAOSHOU_UNAVAILABLE", "妙手采集箱接口暂不可用", "wait")
	default:
		fail(c, http.StatusBadGateway, "COLLECT_BOX_FAILED", "创建妙手采集箱失败，请查看逐店记录", "reconcile")
	}
}

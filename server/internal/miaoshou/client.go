package miaoshou

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"crypto/tls"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"strconv"
	"strings"
	"time"
)

const DefaultBaseURL = "https://openapi-erp.91miaoshou.com"
const shopListPath = "/open/v1/product/shop/shop/get_shop_list"
const commonCollectBoxListPath = "/open/v1/product/common_collect_box/common_collect_box/get_common_collect_box_list"
const commonCollectBoxDetailPath = "/open/v1/product/common_collect_box/common_collect_box/get_common_collect_box_detail"
const createCollectBoxItemPath = "/open/v1/product/collect_box/tiktok/collect_box/create_collect_box_item"
const publishCollectBoxPath = "/open/v1/product/collect_box/tiktok/collect_box/save_move_collect_task"
const categoryMetadataPath = "/open/v1/product/collect_box/tiktok/collect_box/get_category_metadata"
const categoryTreePath = "/open/v1/product/collect_box/tiktok/collect_box/get_category_tree_by_site"
const shopCollectItemInfoPath = "/open/v1/product/collect_box/tiktok/collect_box/get_shop_collect_item_info"
const shopWarehouseListPath = "/open/v1/product/collect_box/tiktok/collect_box/get_shop_warehouse_list"
const brandListPath = "/open/v1/product/collect_box/tiktok/collect_box/get_brand_list"
const manufacturerListPath = "/open/v1/product/collect_box/tiktok/collect_box/get_manufacturer_list"
const responsiblePersonListPath = "/open/v1/product/collect_box/tiktok/collect_box/get_responsible_person_list"
const priceTemplateListPath = "/open/v1/product/collect_box/tiktok/price_template/get_price_template_list"
const siteDefaultSettingPath = "/open/v1/product/collect_box/tiktok/price_template/get_site_default_setting"

const (
	defaultMiaoshouTimeout  = 30 * time.Second
	commonCollectBoxTimeout = 90 * time.Second
)

var ErrUnavailable = errors.New("妙手店铺接口暂不可用")

// 明确拒绝与临时不可用必须区分，防止字典刷新遭拒时沿用历史授权资料。
var ErrRequestRejected = fmt.Errorf("%w: 妙手接口拒绝请求", ErrUnavailable)

type Client struct {
	AppKey, AppSecret, BaseURL string
	HTTP                       *http.Client
}

type Shop struct {
	ParentShopID string
	IsCb, IsCnsc *int
	ExternalID   string
	Site         string
	SiteName     string
	Name         string
	Nick         string
	Platform     string
	Status       string
	ExpiresAt    *time.Time
	LastAuthAt   *time.Time
}

type CommonCollectBoxPage struct {
	DetailList []json.RawMessage
	Total      int
}

// CollectBoxCreateRequest 是妙手 TK 采集箱创建接口的受控请求模型。
// 外部接口的字段名保持原样，避免在调用边界再做一次不透明的 JSON 拼装。
type CollectBoxCreateRequest struct {
	ShopIDs    []int64              `json:"shopIds"`
	ItemDetail CollectBoxItemDetail `json:"itemDetail"`
}

// CollectBoxPublishRequest 将已创建的采集箱详情发布到目标店铺。
// 创建采集箱和发布是妙手的两个独立动作，调用方必须先保存创建回执。
type CollectBoxPublishRequest struct {
	ShopIDs   []int64 `json:"shopIds"`
	DetailIDs []int64 `json:"detailIds"`
}

type CollectBoxItemDetail struct {
	Site                     string                       `json:"site,omitempty"`
	Title                    string                       `json:"title"`
	Notes                    string                       `json:"notes"`
	ImgURLs                  []string                     `json:"imgUrls"`
	BrandID                  string                       `json:"brandId,omitempty"`
	Weight                   float64                      `json:"weight"`
	PackageLength            float64                      `json:"packageLength"`
	PackageWidth             float64                      `json:"packageWidth"`
	PackageHeight            float64                      `json:"packageHeight"`
	ProductCertifications    []CollectBoxCertification    `json:"productCertifications,omitempty"`
	MainImgVideoURL          string                       `json:"mainImgVideoUrl,omitempty"`
	IsCODOpen                string                       `json:"isCodOpen,omitempty"`
	CID                      string                       `json:"cid"`
	EditModel                string                       `json:"editModel,omitempty"`
	Version                  string                       `json:"version,omitempty"`
	ShopID                   int64                        `json:"shopId,omitempty"`
	DetailID                 int64                        `json:"detailId,omitempty"`
	SizeChartType            string                       `json:"sizeChartType,omitempty"`
	SizeChart                string                       `json:"sizeChart,omitempty"`
	DeliveryOptionSetType    string                       `json:"deliveryOptionSetType,omitempty"`
	SKUMap                   map[string]CollectBoxSKU     `json:"skuMap,omitempty"`
	SKUPropertyList          []CollectBoxSKUProperty      `json:"skuPropertyList,omitempty"`
	ProductAttributes        []CollectBoxProductAttribute `json:"productAttributes,omitempty"`
	CollectBoxDetailShopList []CollectBoxDetailShop       `json:"collectBoxDetailShopList,omitempty"`
}

type CollectBoxCertification struct {
	ID                string                        `json:"id"`
	Files             []CollectBoxCertificationFile `json:"files,omitempty"`
	GmtExpirationDate string                        `json:"gmtExpirationDate,omitempty"`
}

type CollectBoxCertificationFile struct {
	FileID   string `json:"fileId"`
	FileName string `json:"fileName,omitempty"`
	FileType string `json:"fileType,omitempty"`
	FileURL  string `json:"fileUrl,omitempty"`
}

type CollectBoxSKU struct {
	Price                          float64                      `json:"price"`
	PriceIncludeVAT                float64                      `json:"priceIncludeVat,omitempty"`
	OriginPrice                    float64                      `json:"originPrice,omitempty"`
	Stock                          int                          `json:"stock"`
	ItemNum                        string                       `json:"itemNum"`
	IsDelete                       string                       `json:"isDelete"`
	Weight                         float64                      `json:"weight"`
	PreSale                        *CollectBoxPreSale           `json:"preSale,omitempty"`
	ShopIDToWarehouseIDAndStockMap map[string]map[string]string `json:"shopIdToWarehouseIdAndStockMap,omitempty"`
}

type CollectBoxPreSale struct {
	Type                 string `json:"type,omitempty"`
	FulfillmentType      string `json:"fulfillmentType,omitempty"`
	ReleaseDate          string `json:"releaseDate,omitempty"`
	HandlingDurationDays string `json:"handlingDurationDays,omitempty"`
}

type CollectBoxSKUProperty struct {
	AttrName      string               `json:"attrName"`
	AttrID        string               `json:"attrId"`
	AttrValueList []CollectBoxSKUValue `json:"attrValueList"`
}

type CollectBoxSKUValue struct {
	AttrValueID string `json:"attrValueId"`
	AttrValue   string `json:"attrValue"`
	ImgURL      string `json:"imgUrl,omitempty"`
}

type CollectBoxProductAttribute struct {
	AttributeID        string                     `json:"attributeId"`
	AttributeName      string                     `json:"attributeName"`
	AttributeNameAlias string                     `json:"attributeNameAlias,omitempty"`
	AttributeValues    []CollectBoxAttributeValue `json:"attributeValues"`
}

type CollectBoxAttributeValue struct {
	ValueName string `json:"valueName"`
	ValueID   string `json:"valueId"`
}

type CollectBoxDetailShop struct {
	ShopID               int64    `json:"shopId"`
	Site                 string   `json:"site"`
	BrandID              string   `json:"brandId,omitempty"`
	ManufacturerIDs      []string `json:"manufacturerIds,omitempty"`
	ResponsiblePersonIDs []string `json:"responsiblePersonIds,omitempty"`
}

type listRequest struct {
	Platform string `json:"platform"`
	Site     string `json:"site"`
	PageNo   int    `json:"pageNo"`
	PageSize int    `json:"pageSize"`
}

type listResponse struct {
	Result string `json:"result"`
	Code   string `json:"code"`
	Data   struct {
		ShopList []struct {
			ParentShopID json.RawMessage `json:"parentShopId"`
			IsCb         *int            `json:"isCb"`
			IsCnsc       *int            `json:"isCnsc"`
			ShopID       json.RawMessage `json:"shopId"`
			Site         string          `json:"site"`
			SiteName     string          `json:"siteName"`
			PlatformName string          `json:"platformShopName"`
			ShopNick     string          `json:"shopNick"`
			Platform     string          `json:"platform"`
			Status       string          `json:"status"`
			GmtExpire    string          `json:"gmtExpire"`
			GmtLastAuth  string          `json:"gmtLastAuth"`
		} `json:"shopList"`
	} `json:"data"`
}

func (c Client) ListShops(ctx context.Context, platform, site string) ([]Shop, error) {
	if strings.TrimSpace(c.AppKey) == "" || strings.TrimSpace(c.AppSecret) == "" || strings.TrimSpace(platform) == "" || strings.TrimSpace(site) == "" {
		return nil, ErrUnavailable
	}
	if c.BaseURL == "" {
		c.BaseURL = DefaultBaseURL
	}
	if c.HTTP == nil {
		c.HTTP = &http.Client{Timeout: 25 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	}
	result := make([]Shop, 0)
	for page := 1; page <= 100; page++ {
		body, err := json.Marshal(listRequest{Platform: platform, Site: site, PageNo: page, PageSize: 100})
		if err != nil {
			return nil, ErrUnavailable
		}
		timestamp := strconv.FormatInt(time.Now().Unix(), 10)
		sign := sign(c.AppSecret, shopListPath, timestamp, c.AppKey, body)
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, strings.TrimRight(c.BaseURL, "/")+shopListPath, bytes.NewReader(body))
		if err != nil {
			return nil, ErrUnavailable
		}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("x-app-key", c.AppKey)
		req.Header.Set("x-timestamp", timestamp)
		req.Header.Set("x-sign", sign)
		resp, err := c.HTTP.Do(req)
		if err != nil {
			return nil, ErrUnavailable
		}
		data, readErr := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
		resp.Body.Close()
		if readErr != nil || resp.StatusCode != http.StatusOK {
			return nil, ErrUnavailable
		}
		var decoded listResponse
		if json.Unmarshal(data, &decoded) != nil {
			return nil, ErrUnavailable
		}
		if !success(decoded.Result, decoded.Code) {
			return nil, fmt.Errorf("妙手店铺接口返回错误: %s", safeCode(decoded.Code))
		}
		before := len(result)
		for _, item := range decoded.Data.ShopList {
			id := rawString(item.ShopID)
			if id == "" {
				continue
			}
			result = append(result, Shop{ParentShopID: rawString(item.ParentShopID), IsCb: item.IsCb, IsCnsc: item.IsCnsc, ExternalID: id, Site: item.Site, SiteName: item.SiteName, Name: first(item.PlatformName, item.ShopNick, id), Nick: item.ShopNick, Platform: item.Platform, Status: item.Status, ExpiresAt: parseTime(item.GmtExpire), LastAuthAt: parseTime(item.GmtLastAuth)})
		}
		if len(decoded.Data.ShopList) < 100 || len(result) == before {
			break
		}
	}
	return result, nil
}

// ListCommonCollectBox 只读取妙手公共采集箱，不执行认领、编辑或删除。
func (c Client) ListCommonCollectBox(ctx context.Context, pageNo, pageSize int, tabPaneName, sourceItemID string) (CommonCollectBoxPage, error) {
	if pageNo < 1 || pageSize < 1 || pageSize > 500 || strings.TrimSpace(c.AppKey) == "" || strings.TrimSpace(c.AppSecret) == "" {
		return CommonCollectBoxPage{}, ErrUnavailable
	}
	filter := map[string]string{}
	if strings.TrimSpace(tabPaneName) != "" {
		filter["tabPaneName"] = strings.TrimSpace(tabPaneName)
	}
	if strings.TrimSpace(sourceItemID) != "" {
		filter["sourceItemIdKeyword"] = strings.TrimSpace(sourceItemID)
	}
	payload := map[string]any{"pageNo": pageNo, "pageSize": pageSize}
	if len(filter) > 0 {
		payload["filter"] = filter
	}
	var response struct {
		Result string `json:"result"`
		Code   string `json:"code"`
		Data   struct {
			DetailList []json.RawMessage `json:"detailList"`
			Total      int               `json:"total"`
		} `json:"data"`
	}
	if err := c.doSignedJSON(ctx, commonCollectBoxListPath, payload, &response); err != nil {
		return CommonCollectBoxPage{}, err
	}
	return CommonCollectBoxPage{DetailList: response.Data.DetailList, Total: response.Data.Total}, nil
}

// GetCommonCollectBoxDetail 只读取一条公共采集箱详情。
func (c Client) GetCommonCollectBoxDetail(ctx context.Context, detailID string) (json.RawMessage, error) {
	detailID = strings.TrimSpace(detailID)
	if detailID == "" || strings.TrimSpace(c.AppKey) == "" || strings.TrimSpace(c.AppSecret) == "" {
		return nil, ErrUnavailable
	}
	var response struct {
		Result string          `json:"result"`
		Code   string          `json:"code"`
		Data   json.RawMessage `json:"data"`
	}
	if err := c.doSignedJSON(ctx, commonCollectBoxDetailPath, map[string]string{"commonCollectBoxDetailId": detailID}, &response); err != nil {
		return nil, err
	}
	if len(response.Data) == 0 || !json.Valid(response.Data) {
		return nil, errors.New("妙手详情响应无效")
	}
	return response.Data, nil
}

// GetCategoryMetadata 只读取妙手 TK 类目元数据，返回真实的销售属性、商品属性和类目必填规则。
func (c Client) GetCategoryMetadata(ctx context.Context, site string, cid int64, shopIDs []int64) (json.RawMessage, error) {
	site = strings.TrimSpace(site)
	if site == "" || cid <= 0 || len(shopIDs) > 100 || strings.TrimSpace(c.AppKey) == "" || strings.TrimSpace(c.AppSecret) == "" {
		return nil, ErrUnavailable
	}
	params := map[string]interface{}{"site": site, "cid": cid}
	if len(shopIDs) > 0 {
		params["shopIds"] = shopIDs
	}
	return c.readRaw(ctx, categoryMetadataPath, params, "妙手类目属性响应无效")
}

// GetCategoryTreeBySite 只读取妙手 TK 指定站点的类目树，用于选择真实末级 CID。
func (c Client) GetCategoryTreeBySite(ctx context.Context, site string) (json.RawMessage, error) {
	site = strings.TrimSpace(site)
	if site == "" || strings.TrimSpace(c.AppKey) == "" || strings.TrimSpace(c.AppSecret) == "" {
		return nil, ErrUnavailable
	}
	return c.readRaw(ctx, categoryTreePath, map[string]string{"site": site}, "妙手类目树响应无效")
}

// GetShopCollectItemInfo 只读取指定店铺下采集箱商品详情，不执行认领、编辑或发布。
func (c Client) GetShopCollectItemInfo(ctx context.Context, detailID, shopID int64) (json.RawMessage, error) {
	if detailID <= 0 || shopID <= 0 || strings.TrimSpace(c.AppKey) == "" || strings.TrimSpace(c.AppSecret) == "" {
		return nil, ErrUnavailable
	}
	var response struct {
		Result string          `json:"result"`
		Code   string          `json:"code"`
		Data   json.RawMessage `json:"data"`
	}
	if err := c.doSignedJSON(ctx, shopCollectItemInfoPath, map[string]any{"detailId": detailID, "shopId": shopID}, &response); err != nil {
		return nil, err
	}
	if len(response.Data) == 0 || !json.Valid(response.Data) {
		return nil, errors.New("妙手采集箱店铺详情响应无效")
	}
	return response.Data, nil
}

// GetShopWarehouseList 读取 TK 店铺可用仓库和库存映射，不执行同步或修改。
func (c Client) GetShopWarehouseList(ctx context.Context, shopIDs []int64) (json.RawMessage, error) {
	if len(shopIDs) == 0 || len(shopIDs) > 100 {
		return nil, ErrUnavailable
	}
	return c.readRaw(ctx, shopWarehouseListPath, map[string]any{"shopIds": shopIDs}, "妙手仓库列表响应无效")
}

// GetBrandList 读取指定 TK 店铺已授权品牌，支持妙手的分页令牌。
func (c Client) GetBrandList(ctx context.Context, shopID int64, brandName, nextPageToken string) (json.RawMessage, error) {
	if shopID <= 0 {
		return nil, ErrUnavailable
	}
	payload := map[string]any{"shopId": shopID}
	if strings.TrimSpace(brandName) != "" {
		payload["brandName"] = strings.TrimSpace(brandName)
	}
	if strings.TrimSpace(nextPageToken) != "" {
		payload["nextPageToken"] = strings.TrimSpace(nextPageToken)
	}
	return c.readRaw(ctx, brandListPath, payload, "妙手品牌列表响应无效")
}

func (c Client) GetManufacturerList(ctx context.Context, shopID int64, refresh bool) (json.RawMessage, error) {
	if shopID <= 0 {
		return nil, ErrUnavailable
	}
	return c.readRaw(ctx, manufacturerListPath, map[string]any{"shopId": shopID, "refresh": boolInt(refresh)}, "妙手制造商列表响应无效")
}

func (c Client) GetResponsiblePersonList(ctx context.Context, shopID int64, refresh bool) (json.RawMessage, error) {
	if shopID <= 0 {
		return nil, ErrUnavailable
	}
	return c.readRaw(ctx, responsiblePersonListPath, map[string]any{"shopId": shopID, "refresh": boolInt(refresh)}, "妙手责任人列表响应无效")
}

func (c Client) GetPriceTemplateList(ctx context.Context, name, site, siteType string, pageNo, pageSize int) (json.RawMessage, error) {
	if pageNo < 1 || pageSize < 1 || pageSize > 20 {
		return nil, ErrUnavailable
	}
	payload := map[string]any{"pageNo": pageNo, "pageSize": pageSize}
	if strings.TrimSpace(name) != "" {
		payload["name"] = strings.TrimSpace(name)
	}
	if strings.TrimSpace(site) != "" {
		payload["site"] = strings.TrimSpace(site)
	}
	if strings.TrimSpace(siteType) != "" {
		payload["siteType"] = strings.TrimSpace(siteType)
	}
	return c.readRaw(ctx, priceTemplateListPath, payload, "妙手定价模板响应无效")
}

func (c Client) GetSiteDefaultSetting(ctx context.Context) (json.RawMessage, error) {
	return c.readRaw(ctx, siteDefaultSettingPath, map[string]any{}, "妙手站点默认配置响应无效")
}

func boolInt(value bool) int {
	if value {
		return 1
	}
	return 0
}

func (c Client) readRaw(ctx context.Context, apiPath string, payload interface{}, invalidMessage string) (json.RawMessage, error) {
	if strings.TrimSpace(c.AppKey) == "" || strings.TrimSpace(c.AppSecret) == "" {
		return nil, ErrUnavailable
	}
	var response struct {
		Result string          `json:"result"`
		Code   string          `json:"code"`
		Data   json.RawMessage `json:"data"`
	}
	if err := c.doSignedJSON(ctx, apiPath, payload, &response); err != nil {
		return nil, err
	}
	if (response.Result == "" && response.Code == "") || (response.Result != "" && !strings.EqualFold(response.Result, "success")) || (response.Code != "" && !strings.EqualFold(response.Code, "success")) {
		return nil, errors.New(invalidMessage)
	}
	var fields map[string]json.RawMessage
	if json.Unmarshal(response.Data, &fields) != nil || len(fields) == 0 {
		return nil, errors.New(invalidMessage)
	}
	key := map[string]string{
		categoryMetadataPath: "categoryMetadata", categoryTreePath: "cateTree", shopWarehouseListPath: "shopWarehouseList",
		brandListPath: "brandList", manufacturerListPath: "manufacturerList", responsiblePersonListPath: "responsiblePersonList", priceTemplateListPath: "priceTemplateList",
	}[apiPath]
	if key != "" {
		expected := byte('[')
		if apiPath == categoryMetadataPath || apiPath == categoryTreePath {
			expected = '{'
		}
		if v := fields[key]; len(v) == 0 || v[0] != expected || string(v) == "{}" {
			return nil, errors.New(invalidMessage)
		}
	}
	return response.Data, nil
}

// CreateCollectBoxProduct 创建 TK 采集箱商品。该方法只创建采集箱资料，不调用产品发布接口。
func (c Client) CreateCollectBoxProduct(ctx context.Context, request CollectBoxCreateRequest) (int64, error) {
	if len(request.ShopIDs) == 0 || len(request.ShopIDs) > 100 || strings.TrimSpace(c.AppKey) == "" || strings.TrimSpace(c.AppSecret) == "" {
		return 0, ErrUnavailable
	}
	item := request.ItemDetail
	if len([]rune(strings.TrimSpace(item.Title))) < 25 || len([]rune(item.Title)) > 255 || strings.TrimSpace(item.Notes) == "" || len(item.ImgURLs) == 0 || len(item.ImgURLs) > 15 || item.Weight < 0.001 || item.Weight > 100 || item.PackageLength < 1 || item.PackageWidth < 1 || item.PackageHeight < 1 || strings.TrimSpace(item.CID) == "" {
		return 0, ErrUnavailable
	}
	if c.BaseURL == "" {
		c.BaseURL = DefaultBaseURL
	}
	if c.HTTP == nil {
		c.HTTP = &http.Client{Timeout: 30 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	}
	var response struct {
		Result string          `json:"result"`
		Code   string          `json:"code"`
		Data   json.RawMessage `json:"data"`
	}
	if err := c.doSignedJSON(ctx, createCollectBoxItemPath, request, &response); err != nil {
		return 0, err
	}
	if !writeAccepted(response.Result, response.Code) {
		return 0, fmt.Errorf("妙手采集箱创建失败: %s", safeCode(first(response.Code, response.Result)))
	}
	var data struct {
		DetailID json.RawMessage `json:"detailId"`
	}
	if len(response.Data) == 0 || json.Unmarshal(response.Data, &data) != nil {
		return 0, errors.New("妙手采集箱响应无效")
	}
	id := rawString(data.DetailID)
	if id == "" {
		return 0, errors.New("妙手采集箱响应缺少 detailId")
	}
	parsed, err := strconv.ParseInt(id, 10, 64)
	if err != nil || parsed <= 0 {
		return 0, errors.New("妙手采集箱 detailId 无效")
	}
	return parsed, nil
}

// PublishCollectBoxProducts 发布已存在的 TK 采集箱详情。
func (c Client) PublishCollectBoxProducts(ctx context.Context, request CollectBoxPublishRequest) error {
	if len(request.ShopIDs) == 0 || len(request.ShopIDs) > 200 || len(request.DetailIDs) == 0 || len(request.DetailIDs) > 200 || strings.TrimSpace(c.AppKey) == "" || strings.TrimSpace(c.AppSecret) == "" {
		return ErrUnavailable
	}
	var response struct {
		Result string `json:"result"`
		Code   string `json:"code"`
		Reason string `json:"reason"`
	}
	err := c.doSignedJSON(ctx, publishCollectBoxPath, request, &response)
	// 只有明确拒绝才记为失败。超时、空回执及相互矛盾的状态都要回查，不能重发。
	if strings.EqualFold(response.Result, "error") || strings.EqualFold(response.Result, "fail") {
		return collectFailure(response.Result, response.Code, response.Reason, true)
	}
	if err != nil {
		return err
	}
	if !writeAccepted(response.Result, response.Code) {
		return ErrUnavailable
	}
	return nil
}

func (c Client) doSignedJSON(ctx context.Context, apiPath string, payload any, output any) error {
	if c.BaseURL == "" {
		c.BaseURL = DefaultBaseURL
	}
	if c.HTTP == nil {
		// 超时由请求上下文按接口类型控制，避免 http.Client.Timeout 把公共采集箱提前截断。
		c.HTTP = &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	}
	requestCtx, cancel := context.WithTimeout(ctx, signedJSONTimeout(apiPath))
	defer cancel()
	body, err := json.Marshal(payload)
	if err != nil {
		return fmt.Errorf("%w: 请求参数编码失败", ErrUnavailable)
	}
	timestamp := strconv.FormatInt(time.Now().Unix(), 10)
	signature := sign(c.AppSecret, apiPath, timestamp, c.AppKey, body)
	req, err := http.NewRequestWithContext(requestCtx, http.MethodPost, strings.TrimRight(c.BaseURL, "/")+apiPath, bytes.NewReader(body))
	if err != nil {
		return fmt.Errorf("%w: 创建请求失败", ErrUnavailable)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("x-app-key", c.AppKey)
	req.Header.Set("x-timestamp", timestamp)
	req.Header.Set("x-sign", signature)
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return fmt.Errorf("%w: %s", ErrUnavailable, transportFailureDetail(err, requestCtx, ctx, apiPath))
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
	if err != nil {
		return fmt.Errorf("%w: 读取妙手响应失败", ErrUnavailable)
	}
	collect := apiPath == createCollectBoxItemPath || apiPath == publishCollectBoxPath || strings.Contains(apiPath, "/picture_space/") || strings.HasSuffix(apiPath, "/save_shop_collect_item_info") || apiPath == shopCollectItemInfoPath || apiPath == publishRecordsPath
	if collect && resp.StatusCode != http.StatusOK {
		var rejected struct{ Reason, Message string }
		_ = json.Unmarshal(data, &rejected)
		return collectHTTPError(resp.StatusCode, first(rejected.Reason, rejected.Message, http.StatusText(resp.StatusCode)))
	}
	if collect {
		var reply struct {
			Result               string
			Code                 json.RawMessage
			Reason, Message, Msg string
			Data                 json.RawMessage
		}
		if json.Unmarshal(data, &reply) == nil {
			code := rawString(reply.Code)
			failed := strings.EqualFold(reply.Result, "error") || strings.EqualFold(reply.Result, "fail")
			if failed || !success(reply.Result, code) || strings.EqualFold(reply.Result, "success") && !writeAccepted(reply.Result, code) {
				// 返回详情号或矛盾状态时保留待核实，避免把不明确的结果当成可重试。
				return collectFailure(reply.Result, code, first(reply.Reason, reply.Message, reply.Msg), failed && !strings.EqualFold(code, "success") && code != "0" && !bytes.Contains(reply.Data, []byte("detailId")))
			}
		}
	}
	if resp.StatusCode >= 400 && resp.StatusCode < 500 && resp.StatusCode != 429 {
		return fmt.Errorf("%w（HTTP %d，凭据或权限可能失效）", ErrRequestRejected, resp.StatusCode)
	}
	if resp.StatusCode == http.StatusTooManyRequests {
		return fmt.Errorf("%w: 妙手接口请求频率受限（HTTP 429）", ErrUnavailable)
	}
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("%w: 妙手接口返回 HTTP %d", ErrUnavailable, resp.StatusCode)
	}
	if err := json.Unmarshal(data, output); err != nil {
		return fmt.Errorf("%w: 妙手响应格式无效", ErrUnavailable)
	}
	var envelope struct {
		Result string `json:"result"`
		Code   string `json:"code"`
		Reason string `json:"reason"`
	}
	if err := json.Unmarshal(data, &envelope); err != nil {
		return fmt.Errorf("%w: 妙手响应格式无效", ErrUnavailable)
	}
	if !success(envelope.Result, envelope.Code) {
		return fmt.Errorf("%w: 妙手接口返回业务错误（%s）", ErrUnavailable, safeCode(first(envelope.Code, envelope.Reason)))
	}
	return nil
}

func signedJSONTimeout(apiPath string) time.Duration {
	if apiPath == commonCollectBoxListPath || apiPath == commonCollectBoxDetailPath {
		return commonCollectBoxTimeout
	}
	return defaultMiaoshouTimeout
}

func transportFailureDetail(err error, requestCtx, parentCtx context.Context, apiPath string) string {
	if errors.Is(err, context.DeadlineExceeded) || requestCtx.Err() == context.DeadlineExceeded {
		if parentCtx.Err() != nil {
			return "请求被调用方取消"
		}
		return fmt.Sprintf("妙手接口响应超时（等待超过 %d 秒）", int(signedJSONTimeout(apiPath)/time.Second))
	}
	var dnsErr *net.DNSError
	if errors.As(err, &dnsErr) {
		if dnsErr.IsTimeout {
			return "DNS 解析超时，无法找到妙手接口地址"
		}
		return "DNS 解析失败，无法找到妙手接口地址"
	}
	var certErr *tls.CertificateVerificationError
	if errors.As(err, &certErr) {
		return "TLS 证书校验失败"
	}
	var recordErr *tls.RecordHeaderError
	if errors.As(err, &recordErr) {
		return "TLS 握手失败"
	}
	lower := strings.ToLower(err.Error())
	if strings.Contains(lower, "tls") || strings.Contains(lower, "certificate") || strings.Contains(lower, "handshake") {
		return "TLS 握手或证书校验失败"
	}
	var opErr *net.OpError
	if errors.As(err, &opErr) {
		switch opErr.Op {
		case "dial":
			return "网络连接失败，无法连接妙手接口"
		case "read":
			return "网络读取失败，妙手接口连接中断"
		case "write":
			return "网络发送失败，无法向妙手接口提交请求"
		}
	}
	return "网络请求失败，无法取得妙手接口响应"
}

// UnavailableDetail 返回妙手接口不可用错误中不包含凭据的具体原因。
// 仅返回客户端主动生成的安全文本，避免把第三方响应原文透传到前端。
func UnavailableDetail(err error) string {
	if err == nil || !errors.Is(err, ErrUnavailable) {
		return ""
	}
	detail := strings.TrimSpace(strings.TrimPrefix(err.Error(), ErrUnavailable.Error()))
	detail = strings.TrimSpace(strings.TrimLeft(detail, ":："))
	if len(detail) > 180 {
		if r := []rune(detail); len(r) > 180 {
			return string(r[:180])
		}
	}
	return detail
}

func sign(secret, path, timestamp, key string, body []byte) string {
	content := secret + path + timestamp + key + string(body) + secret
	h := hmac.New(sha256.New, []byte(secret))
	_, _ = h.Write([]byte(content))
	return hex.EncodeToString(h.Sum(nil))
}
func rawString(raw json.RawMessage) string {
	var s string
	if json.Unmarshal(raw, &s) == nil {
		return strings.TrimSpace(s)
	}
	var n json.Number
	if json.Unmarshal(raw, &n) == nil {
		return n.String()
	}
	return ""
}
func first(values ...string) string {
	for _, v := range values {
		if strings.TrimSpace(v) != "" {
			return strings.TrimSpace(v)
		}
	}
	return ""
}
func safeCode(value string) string {
	value = strings.TrimSpace(value)
	if len(value) > 64 {
		return value[:64]
	}
	for _, r := range value {
		if r < '0' || r > 'z' {
			return "provider_error"
		}
	}
	return value
}
func success(result, code string) bool {
	return strings.EqualFold(result, "success") || strings.EqualFold(code, "success") || (result == "" && code == "")
}
func parseTime(raw string) *time.Time {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil
	}
	for _, layout := range []string{"2006-01-02 15:04:05", "2006-01-02T15:04:05Z07:00", "2006-01-02T15:04:05.000Z07:00"} {
		if t, e := time.ParseInLocation(layout, raw, time.Local); e == nil {
			return &t
		}
	}
	return nil
}

package httpapi

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"math/big"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"tapams/server/internal/assets"
	"tapams/server/internal/db"
	"tapams/server/internal/identity"
	m "tapams/server/internal/miaoshou"
)

// 单稿发布快照。目标店铺、类目和销售属性均来自发布稿已核对配置，服务端不猜测妙手编号。
type singleDraft struct {
	db.Draft
	CurrentTemplate uuid.UUID `json:"current_template_id"`

	ShopEdits db.DraftShopEdits           `json:"shop_edits"`
	Layout    *db.PictureLayout           `json:"picture_layout"`
	Cover     uuid.UUID                   `json:"cover"`
	Chart     uuid.UUID                   `json:"chart_cover"`
	SKUImages map[string]uuid.UUID        `json:"sku_covers"`
	WeightG   int                         `json:"weight_g"`
	Settings  *db.DraftSettings           `json:"settings"`
	Revision  int                         `json:"revision"`
	Overrides map[string]db.DraftOverride `json:"overrides"`
	Rows      []struct {
		SKU   string `json:"sku"`
		Color string `json:"color_code"`
		Size  string `json:"size_code"`
	} `json:"skus"`
	Base struct {
		DefaultTHB string `json:"delivery_price_thb"`
		StyleCode  string `json:"style_code"`
		Style      struct {
			StyleID   uuid.UUID   `json:"style_id"`
			Category  string      `json:"category_id"`
			Weight    int         `json:"weight_g"`
			Currency  string      `json:"currency"`
			Price     json.Number `json:"price"`
			Logistics struct {
				OriginPrice    json.Number
				OriginCurrency string
				PriceTHB       string
			}
			Attributes struct {
				Materials []struct {
					ID         uuid.UUID `json:"asset_id"`
					Kind       string
					Processing string
				} `json:"product_materials"`
				Options map[string]struct{ Price json.Number } `json:"option_prices"`
				Plain   []string                               `json:"plain_colors"`
				Detail  struct {
					Measurement string
					Layout      []detailBlock
					OmitImages  bool `json:"omit_template_images"`
				} `json:"product_detail"`
			}
		}
	} `json:"base"`
}

type storedListing struct {
	Config struct {
		CID        string
		Attributes []m.CollectBoxProductAttribute `json:"productAttributes"`
		Shops      []m.CollectBoxDetailShop       `json:"collectBoxDetailShopList"`
		Props      []m.CollectBoxSKUProperty      `json:"skuPropertyList"`
		Length     float64                        `json:"packageLength"`
		Width      float64                        `json:"packageWidth"`
		Height     float64                        `json:"packageHeight"`
		COD        string                         `json:"isCodOpen"`
	} `json:"miaoshou"`
	Meta struct {
		CID                string   `json:"cid"`
		Shops              []string `json:"shop_ids"`
		Stock              *int
		Warehouses         map[string]string
		ChartRequired      bool   `json:"size_chart_required"`
		SalesMappingSource string `json:"sales_mapping_source"`
		Choices            struct {
			Color, Size struct{ Values map[string]string }
		}
		Keys       []string             `json:"sample_keys"`
		SampleCID  string               `json:"sample_cid"`
		SampleShop string               `json:"sample_shop"`
		Profiles   map[string]shopSales `json:"shop_sales"`
	} `json:"miaoshou_metadata"`
}

type singlePlan struct {
	profile                  shopSales
	item                     m.CollectBoxItemDetail
	main, detail             []uuid.UUID
	chart                    uuid.UUID
	sku                      map[string]uuid.UUID
	description, measurement string
	layout                   []detailBlock
	publishCopies            map[uuid.UUID]uuid.UUID
}

func (p singlePlan) pictures() []uuid.UUID {
	ids := append(append([]uuid.UUID{}, p.main...), p.detail...)
	if p.chart != uuid.Nil {
		ids = append(ids, p.chart)
	}
	for _, id := range p.sku {
		ids = append(ids, id)
	}
	return ids
}

var listingMoney = regexp.MustCompile(`^[0-9]{1,10}(\.[0-9]{1,4})?$`)
var listingRate = regexp.MustCompile(`^[0-9]{1,3}(\.[0-9]{1,6})?$`)
var errListingMoney = errors.New("请核对人民币货源价，并填写有效的泰铢税前售价")

// 泰国站采集箱的两项售价均用泰铢，货源价保留人民币。最终覆盖价只换算一次。
func thaiPrice(amount, currency, rate string) (float64, error) {
	if !listingMoney.MatchString(amount) {
		return 0, errListingMoney
	}
	price, ok := new(big.Rat).SetString(amount)
	if !ok || price.Sign() <= 0 {
		return 0, errListingMoney
	}
	switch currency {
	case "CNY":
		if !listingRate.MatchString(rate) {
			return 0, errListingMoney
		}
		r, ok := new(big.Rat).SetString(rate)
		if !ok || r.Sign() <= 0 {
			return 0, errListingMoney
		}
		price.Mul(price, r)
	case "THB":
		if rate != "" {
			return 0, errListingMoney
		}
	default:
		return 0, errListingMoney
	}
	result, err := strconv.ParseFloat(price.FloatString(2), 64)
	if err != nil || result <= 0 || result >= 1e10 {
		return 0, errListingMoney
	}
	return result, nil
}

func buildSinglePlan(d singleDraft, config json.RawMessage, t db.DraftTarget, shop int64) (singlePlan, error) {
	var p singlePlan
	bad := identity.ErrInput
	var a storedListing
	if json.Unmarshal(config, &a) != nil || d.ID != t.Draft || d.Revision != t.Revision || len(d.Rows) == 0 || len(d.Base.Style.Attributes.Plain) > 0 {
		return p, bad
	}
	if a.Meta.SalesMappingSource != "miaoshou_category" {
		return p, bad
	}
	key := strconv.FormatInt(shop, 10)
	profile, err := selectShopSales(&a, d, key)
	if err != nil {
		return p, bad
	}
	p.profile = profile
	c := a.Config
	style := d.Base.Style
	rawCost := strings.TrimSpace(style.Logistics.OriginPrice.String())
	cost, parseErr := style.Logistics.OriginPrice.Float64()
	if parseErr != nil || cost <= 0 || !listingMoney.MatchString(rawCost) {
		return p, bad
	}
	if style.Logistics.OriginCurrency != "CNY" {
		return p, errListingMoney
	}
	if len(c.Attributes) > 100 || len(c.Props) != 2 || len(c.Attributes) == 0 || a.Meta.Stock == nil || strings.TrimSpace(c.CID) == "" || strings.TrimSpace(style.Currency) == "" || !listingMoney.MatchString(style.Price.String()) {
		return p, bad
	}
	wh := a.Meta.Warehouses[key]
	if wh == "" || len(c.Shops) != 1 || len(a.Meta.Warehouses) == 0 {
		return p, bad
	}
	item := &p.item
	for _, s := range c.Shops {
		if s.ShopID == shop && strings.EqualFold(s.Site, "TH") {
			item.CollectBoxDetailShopList = append(item.CollectBoxDetailShopList, s)
		}
	}
	if len(item.CollectBoxDetailShopList) != 1 {
		return p, bad
	}
	if d.WeightG == 0 {
		d.WeightG = style.Weight
	}
	item.Weight = float64(d.WeightG) / 1000
	item.Title = strings.TrimSpace(d.Title)
	item.PackageLength, item.PackageWidth, item.PackageHeight = c.Length, c.Width, c.Height
	if d.Settings != nil {
		for name, n := range d.Settings.Package {
			switch name {
			case "packageLength":
				item.PackageLength = n
			case "packageWidth":
				item.PackageWidth = n
			case "packageHeight":
				item.PackageHeight = n
			}
		}
	}
	if item.PackageLength < 1 || item.PackageWidth < 1 || item.PackageHeight < 1 || item.Weight <= 0 || item.Weight > 100 || item.PackageLength > 1000 || item.PackageHeight > 1000 || item.PackageWidth > 1000 || strings.IndexFunc(item.Title, func(r rune) bool { return unicode.Is(unicode.Thai, r) }) < 0 || c.COD != "" && c.COD != "0" && c.COD != "1" {
		return p, bad
	}
	item.CID, item.IsCODOpen, item.DeliveryOptionSetType = c.CID, c.COD, "default"
	attrIDs := map[string]bool{}
	for _, attr := range c.Attributes {
		if attr.AttributeID == "" || attr.AttributeName == "" || attrIDs[attr.AttributeID] || len(attr.AttributeValues) == 0 {
			return p, bad
		}
		attrIDs[attr.AttributeID] = true
		for _, v := range attr.AttributeValues {
			if v.ValueID == "" || v.ValueName == "" {
				return p, bad
			}
		}
	}
	item.ProductAttributes = c.Attributes
	item.EditModel = "shop"
	item.ShopID = shop
	if strings.TrimSpace(item.BrandID) == "" {
		item.BrandID = "0"
	}
	p.description = d.Description
	if d.Layout != nil {
		r := db.DraftRevision{Images: d.Images, Cover: d.Cover, Layout: d.Layout, SKUCovers: d.SKUImages}
		if d.Chart != uuid.Nil {
			r.ChartCover = &d.Chart
		}
		var ok bool
		if d.Images, ok = r.SelectedPictures(); !ok || len(d.Layout.Detail) == 0 {
			return p, bad
		}
	}
	p.measurement = style.Attributes.Detail.Measurement
	p.layout = style.Attributes.Detail.Layout
	original := map[uuid.UUID]bool{}
	materials := map[uuid.UUID]bool{}
	chartMaterials := map[uuid.UUID]bool{}
	for _, asset := range style.Attributes.Materials {
		materials[asset.ID] = true
		if asset.Kind == "size" {
			chartMaterials[asset.ID] = true
		}
		if asset.Processing == "original" {
			original[asset.ID] = true
		}
	}
	p.chart = d.Chart
	foundChart := d.Chart == uuid.Nil
	foundCover := d.Cover == uuid.Nil
	p.sku = map[string]uuid.UUID{}
	for _, image := range d.Images {
		var flag struct {
			Fallback bool
			Chart    bool `json:"size_chart"`
		}
		if json.Unmarshal(image.Transform, &flag) != nil || flag.Fallback {
			return p, bad
		}
		switch image.Kind {
		case "main":
			if image.Asset == d.Cover {
				foundCover = true
				p.main = append([]uuid.UUID{image.Asset}, p.main...)
			} else {
				p.main = append(p.main, image.Asset)
			}
		case "detail":
			if image.Asset == d.Chart {
				foundChart = true
			}
			if flag.Chart && p.chart == uuid.Nil {
				p.chart = image.Asset
			}
			if !flag.Chart && image.Asset != p.chart {
				p.detail = append(p.detail, image.Asset)
			}
		case "sku":
			if p.sku[image.Color] == uuid.Nil || d.SKUImages[image.Color] == image.Asset {
				p.sku[image.Color] = image.Asset
			}
		}
	}
	if !foundCover || !foundChart {
		return p, bad
	}
	if p.chart == uuid.Nil && d.SizeChart != nil && d.SizeChart.Asset != nil {
		p.chart = *d.SizeChart.Asset
		// 仅信任本稿商品快照中的尺码图，兼容旧稿的待确认标记和原样素材。
		// 此处不放宽公共详情图的原样素材校验。
		if p.chart == uuid.Nil || (!chartMaterials[p.chart] && !original[p.chart]) {
			return p, bad
		}
	}
	if d.Order != nil {
		if !db.ValidOrder(d.Order.Detail, len(p.detail)) || !db.ValidOrder(d.Order.SKU, len(d.Colors)) {
			return p, bad
		}
		p.detail = permutePictures(p.detail, d.Order.Detail)
		if p.layout != nil {
			if !p.orderInserts(d.Order.Inserts) {
				return p, bad
			}
		} else if len(d.Order.Inserts) > 0 {
			inserts := d.InsertAssets()
			if d.ProductDetail == nil || !db.ValidOrder(d.Order.Inserts, len(inserts)) {
				return p, bad
			}
			detail := *d.ProductDetail
			detail.AssetIDs = permutePictures(inserts, d.Order.Inserts)
			d.ProductDetail = &detail
		}
	}
	if style.Attributes.Detail.OmitImages {
		p.detail = nil
	} else if len(p.detail) == 0 && (p.layout != nil || p.chart != uuid.Nil) {
		// 尺码图不能充当组合贴图生成的详情图。
		return p, bad
	}
	if p.layout != nil {
		if err := p.arrangeDetail(materials); err != nil {
			return p, bad
		}
	} else if d.ProductDetail != nil {
		for _, id := range d.ProductDetail.AssetIDs {
			if id != p.chart {
				if !original[id] {
					return p, bad
				}
				p.detail = append(p.detail, id)
			}
		}
	}
	if a.Meta.ChartRequired && p.chart == uuid.Nil {
		return p, chartProblem()
	}
	if len(p.main) < 1 || len(p.main) > 9 || len(p.detail) > 30 {
		return p, bad
	}
	item.SKUMap = map[string]m.CollectBoxSKU{}
	known := map[string]m.CollectBoxSKU{}
	for _, k := range a.Meta.Keys {
		known[k] = m.CollectBoxSKU{}
	}
	used := [2]map[string]string{{}, {}}
	selected := map[string]uuid.UUID{}
	for _, row := range d.Rows {
		if x := d.SKUImages[row.Color]; x != uuid.Nil && x != p.sku[row.Color] {
			return p, bad
		}
		selected[row.Color] = p.sku[row.Color]
		color, size := a.Meta.Choices.Color.Values[row.Color], a.Meta.Choices.Size.Values[row.Size]
		if color == "" || size == "" || color == size || p.sku[row.Color] == uuid.Nil || row.SKU == "" || len(row.SKU) > 50 || strings.ContainsAny(row.SKU, " \n\t") {
			return p, bad
		}
		k, e := matchListingSaleKey(known, color, size)
		if e != nil {
			return p, bad
		}
		if _, ok := item.SKUMap[k]; ok {
			return p, bad
		}
		used[0][color] = row.Color
		used[1][size] = row.Size
		price := style.Price.String()
		if option := style.Attributes.Options[row.Color].Price; option != "" {
			price = option.String()
		}
		stock := *a.Meta.Stock
		manual := d.Overrides[row.SKU]
		rowCost := cost
		if manual.OriginPrice != "" {
			if !listingMoney.MatchString(manual.OriginPrice) {
				return p, bad
			}
			rowCost, e = strconv.ParseFloat(manual.OriginPrice, 64)
			if e != nil || rowCost <= 0 {
				return p, bad
			}
		}
		if manual.Price != "" {
			price = manual.Price
		}
		if manual.Stock != nil {
			stock = *manual.Stock
		}
		if t.Price != "" {
			price = t.Price
		}
		if t.Stock != nil {
			stock = *t.Stock
		}
		// 泰铢单独定价，店铺覆盖优先于 SKU 和商品快照，禁止与旧汇率混用。
		currency := style.Currency
		direct := t.PriceTHB
		if currency == "CNY" && direct == "" {
			direct = manual.PriceTHB
			if direct == "" {
				direct = style.Logistics.PriceTHB
			}
		}
		if direct != "" {
			if !db.ValidTHB(direct) || t.Price != "" || t.Rate != "" || (currency != "THB" && currency != "CNY") {
				return singlePlan{}, errListingMoney
			}
			price, currency = direct, "THB"
		}
		amount, e := thaiPrice(price, currency, t.Rate)
		if e != nil {
			return p, e
		}
		if stock < 0 {
			return p, bad
		}
		item.SKUMap[k] = m.CollectBoxSKU{ItemNum: row.SKU, Price: amount, PriceIncludeVAT: amount, OriginPrice: rowCost, Stock: stock, Weight: item.Weight, IsDelete: "0", PreSale: &m.CollectBoxPreSale{Type: "NONE"}, ShopIDToWarehouseIDAndStockMap: map[string]map[string]string{key: {wh: strconv.Itoa(stock)}}}
	}
	p.sku = selected
	for i, axis := range c.Props {
		prop := m.CollectBoxSKUProperty{AttrID: axis.AttrID, AttrName: axis.AttrName}
		for _, v := range axis.AttrValueList {
			code, ok := used[i][v.AttrValueID]
			if !ok {
				continue
			}
			delete(used[i], v.AttrValueID)
			v.ImgURL = ""
			if i == 0 {
				v.ImgURL = p.sku[code].String()
			}
			prop.AttrValueList = append(prop.AttrValueList, v)
		}
		if len(used[i]) > 0 {
			return p, bad
		}
		item.SKUPropertyList = append(item.SKUPropertyList, prop)
	}
	if d.Order != nil && len(d.Order.SKU) > 0 {
		axis := &item.SKUPropertyList[0]
		byID := make(map[string]m.CollectBoxSKUValue)
		for _, v := range axis.AttrValueList {
			byID[v.AttrValueID] = v
		}
		// 整个颜色选项随图移动。尺码轴、组合键、售价和库存不参与排序。
		axis.AttrValueList = nil
		for _, index := range d.Order.SKU {
			id := a.Meta.Choices.Color.Values[d.Colors[index]]
			if v, ok := byID[id]; ok {
				axis.AttrValueList = append(axis.AttrValueList, v)
				delete(byID, id)
			}
		}
		if len(byID) != 0 {
			return p, bad
		}
	}
	return p, nil
}

func matchListingSaleKey(known map[string]m.CollectBoxSKU, colorID, sizeID string) (string, error) {
	if len(known) > 0 {
		return m.MatchSaleKey(known, colorID, sizeID)
	}
	// 新发布稿不再强制依赖旧采集箱样板。TK 服装采集箱的两个销售轴按
	// 尺码、颜色组成键；正式属性编号仍来自当前类目字典，不在此处猜测。
	if colorID == "" || sizeID == "" || colorID == sizeID || strings.ContainsAny(colorID+sizeID, "; \r\n\t") {
		return "", identity.ErrInput
	}
	return ";" + sizeID + ";" + colorID + ";", nil
}
func (p *singlePlan) materialize(pictures map[uuid.UUID]m.PictureReceipt) error {
	var details, sku []m.PictureReceipt
	var chart *m.PictureReceipt
	for _, id := range p.main {
		img := pictures[id]
		if img.Width != 1000 || img.Height != 1000 {
			return identity.ErrInput
		}
		p.item.ImgURLs = append(p.item.ImgURLs, img.Path)
	}
	for _, id := range p.detail {
		details = append(details, pictures[id])
	}
	if p.chart != uuid.Nil {
		img := pictures[p.chart]
		chart = &img
		p.item.SizeChartType = "image"
		p.item.SizeChart = img.Path
	}
	for i, v := range p.item.SKUPropertyList[0].AttrValueList {
		id, e := uuid.Parse(v.ImgURL)
		if e != nil {
			return e
		}
		img := pictures[id]
		if img.Width != 1000 || img.Height != 1000 {
			return identity.ErrInput
		}
		sku = append(sku, img)
		p.item.SKUPropertyList[0].AttrValueList[i].ImgURL = img.Path
	}
	notes, e := m.ListingNotes(p.description, p.measurement, details, sku, chart)
	if e != nil {
		return e
	}
	if p.layout != nil {
		notes, e = p.richNotes(pictures)
		if e != nil {
			return e
		}
	}
	if strings.Count(notes, "<img ") != len(p.detail) {
		return identity.ErrInput
	}
	p.item.Notes = notes
	return nil
}

func chartProblem() *listingProblem {
	return problem("CHART_REQUIRED", "settings.size_chart", "当前类目要求尺码图，请补充尺码图")
}

func (l *listingCheck) checkedPlan(ctx context.Context, sc *identity.Scope, check db.DraftAssessment, shopID int64) (singlePlan, *listingProblem) {
	required, issue := l.validate(ctx, strconv.FormatInt(shopID, 10), check.Config)
	if issue != nil {
		return singlePlan{}, issue
	}
	plan, err := loadSinglePlan(ctx, sc, check, shopID)
	if err == errListingMoney {
		return plan, problem("PRICE_INVALID", "target.price_thb", err.Error())
	}
	if errors.As(err, &issue) {
		return plan, issue
	}
	if err != nil {
		return plan, problem("SINGLE_CONFIG", "settings", "请检查本店商品规格、包装、库存及图片配置")
	}
	if required && plan.chart == uuid.Nil {
		return plan, chartProblem()
	}
	return plan, nil
}

func loadSinglePlan(ctx context.Context, sc *identity.Scope, assessment db.DraftAssessment, shopID int64) (singlePlan, error) {
	target := assessment.DraftTarget
	rows, err := sc.Queries().DraftPage(ctx, sc.OrganizationID(), target.Draft, target.Revision, 1, 0)
	var d singleDraft
	if err != nil {
		return singlePlan{}, err
	}
	if len(rows) != 1 || json.Unmarshal(rows[0], &d) != nil {
		return singlePlan{}, identity.ErrInput
	}
	if assessment.Plan != nil {
		applyDelivery(&d, *assessment.Plan)
	}
	plan, err := buildSinglePlan(d, assessment.Config, target, shopID)
	if err != nil {
		return singlePlan{}, err
	}
	plan.publishCopies = d.PublishCopies
	return plan, nil
}

// 逐张转存，避免短时间连续写入。结果未知时留存已取得的图片编号，不重发。
func transferPictures(ctx context.Context, sources map[uuid.UUID]string, interval time.Duration, upload func(context.Context, string) (m.PictureReceipt, error)) (map[uuid.UUID]m.PictureReceipt, map[uuid.UUID]string, error) {
	return transferCollectPictures(ctx, sources, interval, upload, &pictureCheckpoint{Receipts: map[uuid.UUID]m.PictureReceipt{}}, nil)
}

func registerSingleCollect(r *gin.Engine, service *identity.Service, assetsService *assets.Service, cache tkCache) {
	registerCollectJobs(r, service)
	r.POST("/api/v1/publication-drafts/collect-one", func(c *gin.Context) {
		var input collectInput
		if decodeLimitedJSON(c, &input, 512*1024) != nil {
			fail(c, 400, "INVALID_ARGUMENT", "请确认采集箱提交内容", "correct")
			return
		}
		targets, ok := input.selected()
		if !ok {
			fail(c, 400, "INVALID_ARGUMENT", "请选择同一版本发布稿下已预检的店铺，每店仅一次", "correct")
			return
		}
		// 每稿只转存一次图片，多店为逐店保存与核验预留时间。
		timeout := 3*time.Minute + time.Duration(len(targets)-1)*5*time.Second
		_ = http.NewResponseController(c.Writer).SetWriteDeadline(time.Now().Add(timeout + 15*time.Second))
		ctx, cancel := context.WithTimeout(context.WithoutCancel(c.Request.Context()), timeout)
		defer cancel()
		_, token, _ := strings.Cut(c.GetHeader("Authorization"), " ")
		request := c.Writer.Header().Get("X-Request-ID")
		auth := func(fn func(*identity.Scope) error) error {
			return service.Authorized(ctx, token, request, "authorizeSubmission", fn)
		}
		// 保存入箱回执和上架回执分别提交事务，任何中断都不能重新发起创建。
		persist := func(fn func(context.Context, *identity.Scope) error) error {
			saveCtx, stop := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
			defer stop()
			return service.Authorized(saveCtx, token, request, "authorizeSubmission", func(sc *identity.Scope) error {
				return fn(saveCtx, sc)
			})
		}
		reply, err := runCollect(ctx, targets, input.Publish, assetsService, cache, nil, auth, persist)
		if err != nil {
			var issue *listingProblem
			if errors.As(err, &issue) {
				fail(c, 409, issue.Code, issue.Message, "refresh")
				return
			}
			writeCollectBoxError(c, err)
			return
		}
		c.JSON(http.StatusOK, reply)
	})
}

type collectScope func(func(*identity.Scope) error) error
type collectPersist func(func(context.Context, *identity.Scope) error) error

// 同步兼容入口和持久化后台任务共用校验、转存、建品、回读与发布流程。
func runCollect(ctx context.Context, targets []db.DraftTarget, publish bool, assetsService *assets.Service, cache tkCache, job *collectJobRun, auth collectScope, persist collectPersist) (gin.H, error) {
	var client m.Client
	entries := make([]collectEntry, len(targets))
	shopIDs := make([]int64, len(targets))
	sources := map[uuid.UUID]string{}
	err := auth(func(sc *identity.Scope) error {
		org := sc.OrganizationID()
		shops, e := sc.Queries().ListShops(ctx, org, "", false)
		if e != nil {
			return e
		}
		client, e = miaoshouClient(ctx, sc)
		if e != nil {
			return e
		}
		rules := newListingCheck(org.String(), client, cache, shops)
		for i, target := range targets {
			var shop db.ShopRow
			for _, s := range shops {
				if s.ID == target.Shop {
					shop = s
					break
				}
			}
			shopID, e := strconv.ParseInt(shop.ExternalShopID, 10, 64)
			if e != nil || shopID <= 0 || !(tkQuery{site: "TH", shops: []int64{shopID}}).allowed([]db.ShopRow{shop}) {
				return identity.ErrDenied
			}
			check, e := checkDelivery(ctx, sc, rules, target, shop)
			if e != nil {
				return e
			}
			if len(check.Reasons) > 0 || check.Digest != target.Expected {
				if len(check.Findings) > 0 {
					return problem(check.Findings[0].Code, check.Findings[0].Path, shop.Name+" · "+check.Findings[0].Message)
				}
				return identity.ErrInput
			}
			plan, issue := rules.checkedPlan(ctx, sc, check, shopID)
			if issue != nil {
				return problem(issue.Code, issue.Path, shop.Name+" · "+issue.Message)
			}
			for _, id := range plan.pictures() {
				if id == uuid.Nil {
					return identity.ErrInput
				}
				if _, ok := sources[id]; ok {
					continue
				}
				// 仅替换传输文件，不改变已校验的原图编号、图文顺序或尺码图位置。
				sourceID := plan.pictureSource(id)
				asset, e := assetsService.Get(ctx, sc, sourceID)
				if e != nil || asset.State != "ready" || asset.SizeBytes < 1 || asset.SizeBytes >= 2000000 || !strings.HasPrefix(asset.MimeType, "image/") {
					return identity.ErrInput
				}
				if asset.Kind != "main" && asset.Kind != "sku" && asset.Kind != "detail" && asset.Kind != "template" {
					return identity.ErrInput
				}
				if sourceID != id && (asset.Kind != "detail" || asset.MimeType != "image/jpeg") {
					return identity.ErrInput
				}
				link, _, e := assetsService.Download(ctx, sc, sourceID)
				if e != nil {
					return e
				}
				sources[id] = link
			}
			entries[i] = collectEntry{target: target, shop: shop, config: check.Config, plan: plan}
			shopIDs[i] = shopID
		}
		if len(entries) > 1 {
			if _, _, err := groupRequest(entries); err != nil {
				return problem("SINGLE_CONFIG", "targets", "各店类目或 SKU 无法合并 · "+collectDiagnostic(err))
			}
		}
		// 同一事务占用每个稿件与店铺的原幂等键，任一目标冲突则整组回滚。
		for i, target := range targets {
			if job != nil {
				entries[i].task.ID = target.Reservation
				continue
			}
			shop := entries[i].shop
			// 外呼之前先提交占位。并发请求或网络中断不得重新发起。
			snapshot, _ := json.Marshal(struct {
				db.DraftTarget
				Publish bool `json:"publish,omitempty"`
			}{target, publish})
			digest := sha256.Sum256(snapshot)
			key := "single:" + target.Draft.String() + ":" + shop.ID.String()
			task, reused, e := sc.Queries().BeginCollectBoxItem(ctx, org, sc.Account().Member, target.Draft, shop.ID, key, digest[:], snapshot)
			if reused {
				return db.ErrShopConflict
			}
			if e != nil {
				return e
			}
			entries[i].task = task
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	saved := newPictureCheckpoint(client, entries, job)
	pictures, ids, err := transferCollectPictures(ctx, sources, 1100*time.Millisecond, client.UploadProductPicture, saved, job)
	var detailID int64
	verified := false
	state := "failed"
	phase := "uploading"
	message := "图片转存失败，已确认 " + strconv.Itoa(len(ids)) + "/" + strconv.Itoa(len(sources)) + " 张，未创建商品"
	if err == nil {
		phase = "rechecking"
		message = "图片已转存，复核未通过，未创建商品"
		err = job.progress(ctx, phase, len(ids), len(sources), nil, 0)
		if err == nil {
			err = auth(func(sc *identity.Scope) error { return checkCollectShops(ctx, sc, entries, client, cache, true) })
		}
	}
	if err == nil {
		for i := range entries {
			if err = entries[i].plan.materialize(pictures); err != nil {
				message = entries[i].shop.Name + " 图片规格或描述图不符，未创建商品"
				break
			}
		}
	}
	if err == nil {
		err = job.progress(ctx, "creating", len(ids), len(sources), nil, 0)
		if err != nil {
			message = "无法记录创建进度，未发起创建"
		} else {
			phase = "creating"
			detailID, verified, err = createCollectGroup(ctx, cache, entries[0].shop.OrgID.String(), client, entries, func(id int64) error {
				return job.progress(ctx, "verifying", len(ids), len(sources), nil, id)
			})
			state, message = collectOutcome(detailID, verified, err)
			if detailID > 0 {
				phase = "verifying"
			}
		}
	}
	if err != nil {
		message += " · " + collectDiagnostic(err)
	}
	reply := gin.H{"id": entries[0].task.ID, "state": state, "verified": verified, "published": false, "message": message, "picture_ids": ids, "phase": phase, "image_done": len(ids), "image_total": len(sources), "reused": saved.Reused, "error_code": m.CollectErrorCode(err)}
	if job != nil && state != "created" {
		reply["reuse"] = saved
	}
	if state == "uncertain" && m.HasCollectDetailHint(err) {
		reply["detail_hint"] = true
	}
	if len(targets) > 1 {
		reply["shop_ids"] = collectShopKeys(targets)
	}
	if detailID > 0 {
		reply["detail_id"] = strconv.FormatInt(detailID, 10)
	}
	detail := strconv.FormatInt(detailID, 10)
	finishCollectRequest(reply, publish, entries, detailID, func(receipts []json.RawMessage) error {
		return persist(func(saveCtx context.Context, sc *identity.Scope) error {
			for i, entry := range entries {
				var e error
				if state == "created" {
					e = sc.Queries().FinishCollectBoxItem(saveCtx, sc.OrganizationID(), entry.task.ID, detail, receipts[i])
				} else {
					e = sc.Queries().FailCollectBoxItem(saveCtx, sc.OrganizationID(), entry.task.ID, state, message, receipts[i])
				}
				if e != nil {
					return e
				}
			}
			return nil
		})
	}, func() publishOutcome {
		if err := auth(func(sc *identity.Scope) error {
			return checkCollectShops(ctx, sc, entries, client, cache, false)
		}); err != nil {
			return failedPublish("skipped", "无法重新确认店铺授权，未提交上架")
		}
		return sendCollectPublish(ctx, client, shopIDs, detailID)
	}, func(result publishOutcome) error {
		return persist(func(saveCtx context.Context, sc *identity.Scope) error {
			for _, entry := range entries {
				if err := sc.Queries().UpdateCollectPublish(saveCtx, sc.OrganizationID(), entry.task.ID, detail, "submitting", result.patch()); err != nil {
					return err
				}
			}
			return nil
		})
	})
	return reply, nil
}

func collectShopKeys(targets []db.DraftTarget) []uuid.UUID {
	ids := make([]uuid.UUID, len(targets))
	for i, t := range targets {
		ids[i] = t.Shop
	}
	return ids
}

// 单店仅创建一次并只读回查一次，入箱与正式发布相互独立。
func createAndVerifyBox(ctx context.Context, cache tkCache, org string, client m.Client, plan singlePlan, created ...func(int64) error) (int64, bool, error) {
	item := plan.item
	if item.ShopID <= 0 || len(item.CollectBoxDetailShopList) != 1 || item.CollectBoxDetailShopList[0].ShopID != item.ShopID || item.CollectBoxDetailShopList[0].Site != "TH" {
		return 0, false, identity.ErrInput
	}
	id, err := client.CreateCollectBoxProduct(ctx, m.CollectBoxCreateRequest{ShopIDs: []int64{item.ShopID}, ItemDetail: item})
	if err != nil || id <= 0 {
		return id, false, err
	}
	if len(created) > 0 {
		if err := created[0](id); err != nil {
			return id, false, err
		}
	}
	got, err := client.VerifyCollectReceipt(ctx, m.CollectReceipt{DetailID: id, ShopID: item.ShopID, Title: item.Title, CID: item.CID, SKUCount: len(item.SKUMap), Expected: &item})
	ok := checkSaleReceipt(ctx, cache, org, client, plan.profile, item, got, err)
	return id, ok, err
}

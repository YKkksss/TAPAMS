package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"tapams/server/internal/db"
	"tapams/server/internal/identity"
	m "tapams/server/internal/miaoshou"
)

// 历史单店稿继续按原修订校验。跨店仅接受本组织当前版本的同款方案。
func checkDelivery(ctx context.Context, sc *identity.Scope, cache tkCache, t db.DraftTarget, shop db.ShopRow, seen map[string]tkSnapshot) (db.DraftAssessment, error) {
	if t.Delivery == nil {
		return sc.Queries().PreflightDraft(ctx, sc.OrganizationID(), t, shop)
	}
	p, config, err := deliveryConfig(ctx, sc, cache, t, shop, seen)
	if err != nil {
		message := "未匹配当前店铺方案，请刷新并核对类目、模板和规格"
		if errors.Is(err, errTKStorage) {
			message = "店铺资料已变化或失效，请刷新后重新检测"
		}
		return db.DraftAssessment{DraftTarget: t, Reasons: []string{"DELIVERY_INVALID"}, Findings: []db.DraftFinding{{Code: "DELIVERY_INVALID", Path: "delivery", Message: message}}}, nil
	}
	return sc.Queries().PreflightDelivery(ctx, sc.OrganizationID(), t, shop, p, config)
}

func deliveryFits(d singleDraft, p db.ShopProduct) bool {
	cid := d.Base.Style.Category
	if d.Settings != nil {
		cid = d.Settings.Category
	}
	template := d.CurrentTemplate
	if template == uuid.Nil {
		template = d.Template
	}
	if cid == "" || cid != p.CID || template != p.Template || len(d.Rows) == 0 {
		return false
	}
	if p.Chart != "" && d.Chart != uuid.Nil && p.Chart != d.Chart.String() {
		return false
	}
	if p.Chart != "" && (d.SizeChart == nil || d.SizeChart.Asset == nil || d.SizeChart.Asset.String() != p.Chart) {
		return false
	}
	colors, sizes := map[string]bool{}, map[string]bool{}
	for _, row := range d.Rows {
		colors[row.Color], sizes[row.Size] = true, true
	}
	if len(colors) != len(p.Colors) || len(sizes) != len(p.Sizes) {
		return false
	}
	for _, v := range p.Colors {
		if !colors[v] {
			return false
		}
	}
	for _, v := range p.Sizes {
		if !sizes[v] {
			return false
		}
	}
	return true
}

// 共享标题、描述和图片。目标店的价格、库存和包裹不能继承来源店的 SKU 特例。
func applyDelivery(d *singleDraft, p db.ShopProduct) {
	d.Settings, d.Overrides, d.WeightG = nil, nil, p.Weight
	style := &d.Base.Style
	style.Attributes.Options = nil
	style.Price, style.Currency = json.Number(p.Price), "CNY"
	style.Logistics.OriginPrice, style.Logistics.OriginCurrency = json.Number(p.Cost), "CNY"
	style.Logistics.PriceTHB = p.PriceTHB
	if p.PriceTHB == "" {
		style.Logistics.PriceTHB = d.Base.DefaultTHB
	}
}

func deliveryConfig(ctx context.Context, sc *identity.Scope, cache tkCache, t db.DraftTarget, shop db.ShopRow, seen map[string]tkSnapshot) (db.ShopProduct, json.RawMessage, error) {
	var p db.ShopProduct
	sel, org := t.Delivery, sc.OrganizationID()
	bad := identity.ErrInput
	if sel == nil || sel.CatalogRevision < 1 || len(sel.Scheme) > 36 || len(sel.SalesRef) > 64 || len(sel.DictionaryShops) > 100 || !slices.Contains(sel.DictionaryShops, shop.ExternalShopID) || cache == nil {
		return p, nil, bad
	}
	rows, err := sc.Queries().DraftPage(ctx, org, t.Draft, t.Revision, 1, 0)
	var d singleDraft
	if err != nil || len(rows) != 1 || json.Unmarshal(rows[0], &d) != nil || d.Base.Style.StyleID == uuid.Nil || d.ID != t.Draft || d.Revision != t.Revision {
		return p, nil, bad
	}
	doc, err := sc.Queries().ShopCatalog(ctx, org, d.Base.Style.StyleID, 0)
	if err != nil || doc.Revision != sel.CatalogRevision {
		return p, nil, bad
	}
	for _, row := range doc.Shops {
		if row.Shop == shop.ExternalShopID && row.Scheme == sel.Scheme {
			p = row
			break
		}
	}
	if p.Shop == "" || !deliveryFits(d, p) || (p.SalesRef != "" && sel.SalesRef != p.SalesRef) {
		return p, nil, bad
	}
	client, err := miaoshouClient(ctx, sc)
	if err != nil {
		return p, nil, errTKStorage
	}
	load := func(kind string, args url.Values) (tkSnapshot, bool) {
		q, err := parseTKQuery(kind, args)
		if err != nil {
			return tkSnapshot{}, false
		}
		key := q.key(org.String(), client)
		snap, ok := seen[key]
		if !ok {
			raw, e := cache.load(ctx, key)
			if e != nil || json.Unmarshal(raw, &snap) != nil {
				return tkSnapshot{}, false
			}
			seen[key] = snap
		}
		return snap, time.Since(snap.At) >= 0 && time.Since(snap.At) < 15*time.Minute
	}
	group := strings.Join(sel.DictionaryShops, ",")
	cat, ok := load("category-metadata", url.Values{"shop_ids": {group}, "site": {"TH"}, "cid": {p.CID}})
	wh, ready := load("warehouses", url.Values{"shop_ids": {group}})
	if !ok || !ready || !warehouseAvailable(wh.Data, p.Shop, p.Warehouse) {
		return p, nil, errTKStorage
	}
	if p.Brand != "0" && p.Brand != "" {
		brands, ok := load("brands", url.Values{"shop_id": {p.Shop}})
		var b struct {
			BrandList []struct {
				BrandID          json.Number
				AuthorizedStatus string
			}
		}
		valid := false
		if ok && json.Unmarshal(brands.Data, &b) == nil {
			for _, brand := range b.BrandList {
				valid = valid || (brand.BrandID.String() == p.Brand && brand.AuthorizedStatus == "AUTHORIZED")
			}
		}
		if !valid {
			return p, nil, errTKStorage
		}
	}
	id, _ := strconv.ParseInt(p.Shop, 10, 64)
	cid, _ := strconv.ParseInt(p.CID, 10, 64)
	style := strings.ToUpper(strings.TrimSpace(d.Base.StyleCode))
	var sales shopSales
	if sel.SalesRef != "" {
		options, _, e := salesLibrary(ctx, cache, org.String(), client, id, cid, style)
		if e != nil {
			return p, nil, e
		}
		for _, v := range options {
			if v.Ref == sel.SalesRef {
				sales = v.Sales
			}
		}
	} else {
		sales, _, err = loadShopSales(ctx, cache, org.String(), client, id, cid, style)
	}
	if err != nil || sales.Shop != p.Shop || sales.CID != p.CID || sales.Style != style {
		return p, nil, errTKStorage
	}
	config, err := assembleDelivery(p, sales, cat, wh, sel.DictionaryShops)
	return p, config, err
}

func assembleDelivery(p db.ShopProduct, sales shopSales, cat, wh tkSnapshot, group []string) (json.RawMessage, error) {
	var dictionary struct {
		CategoryMetadata struct {
			CategoryProductAttrList []productRule
			CategoryConfig          map[string]json.RawMessage
		}
	}
	if json.Unmarshal(cat.Data, &dictionary) != nil {
		return nil, identity.ErrInput
	}
	rules := dictionary.CategoryMetadata.CategoryConfig
	if ruleEnabled(rules["manufacturerIsRequired"]) || ruleEnabled(rules["responsiblePersonIsRequired"]) || ruleEnabled(rules["eprIsRequired"]) {
		return nil, identity.ErrInput
	}
	var attrs []m.CollectBoxProductAttribute
	count := 0
	for _, ids := range p.Attributes {
		if len(ids) > 0 {
			count++
		}
	}
	for _, r := range dictionary.CategoryMetadata.CategoryProductAttrList {
		ids := p.Attributes[r.ID]
		if len(ids) == 0 {
			continue
		}
		a := m.CollectBoxProductAttribute{AttributeID: r.ID, AttributeName: r.Name, AttributeNameAlias: r.Alias}
		if a.AttributeName == "" {
			a.AttributeName = r.AttrName
		}
		for _, v := range r.Values {
			if slices.Contains(ids, v.ID) {
				a.AttributeValues = append(a.AttributeValues, m.CollectBoxAttributeValue{ValueID: v.ID, ValueName: v.Name})
			}
		}
		if len(a.AttributeValues) != len(ids) {
			return nil, identity.ErrInput
		}
		attrs = append(attrs, a)
	}
	if len(attrs) != count || !productSelectionsValid(cat.Data, attrs) {
		return nil, identity.ErrInput
	}
	id, _ := strconv.ParseInt(p.Shop, 10, 64)
	brand := p.Brand
	if brand == "0" {
		brand = ""
	}
	item := map[string]interface{}{"cid": p.CID, "deliveryOptionSetType": "default", "productAttributes": attrs,
		"packageLength": p.Length, "packageWidth": p.Width, "packageHeight": p.Height,
		"collectBoxDetailShopList": []m.CollectBoxDetailShop{{ShopID: id, Site: "TH", BrandID: brand}}}
	if ruleEnabled(rules["codIsSupported"]) || ruleEnabled(rules["isSuppCod"]) {
		item["isCodOpen"] = map[bool]string{true: "1", false: "0"}[p.COD]
	} else if p.COD {
		return nil, identity.ErrInput
	}
	meta := map[string]interface{}{"cid": p.CID, "version": 2, "site": "TH", "shop_ids": group,
		"stock": p.Stock, "warehouses": map[string]string{p.Shop: p.Warehouse}, "fetched_at": cat.At,
		"sales_mapping_source": "miaoshou_category", "shop_sales": map[string]shopSales{p.Shop: sales},
		"dictionary_times":    []time.Time{cat.At, wh.At},
		"size_chart_required": ruleEnabled(rules["sizeChartIsRequired"]) || ruleEnabled(rules["isSizeChartMandatory"])}
	return json.Marshal(map[string]interface{}{"miaoshou": item, "miaoshou_metadata": meta})
}

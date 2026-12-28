package httpapi

import (
	"context"
	"encoding/json"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"tapams/server/internal/db"
	m "tapams/server/internal/miaoshou"
)

type listingProblem db.DraftFinding

func (p *listingProblem) Error() string { return p.Message }

func problem(code, path, message string) *listingProblem {
	return &listingProblem{Code: code, Path: path, Message: message}
}

func dictionaryProblem(label string) *listingProblem {
	return problem("RULES_UNAVAILABLE", "settings.category", "无法获取最新"+label+"，请稍后重新核对")
}

func (p *listingProblem) addTo(check *db.DraftAssessment) {
	check.Reasons = append(check.Reasons, p.Code)
	check.Findings = append(check.Findings, db.DraftFinding(*p))
}

// 同一批次共享已授权范围的字典，包括失败结果。跨请求仍由妙手字典服务合并并发刷新。
type listingCheck struct {
	org    string
	client m.Client
	cache  tkCache
	shops  []db.ShopRow
	seen   map[string]tkSnapshot
}

func newListingCheck(org string, client m.Client, cache tkCache, shops []db.ShopRow) *listingCheck {
	return &listingCheck{org: org, client: client, cache: cache, shops: shops, seen: map[string]tkSnapshot{}}
}

func (l *listingCheck) read(ctx context.Context, kind, label string, args url.Values) (tkSnapshot, *listingProblem) {
	q, err := parseTKQuery(kind, args)
	if err != nil || len(q.shops) == 0 || !q.allowed(l.shops) {
		return tkSnapshot{}, problem("SHOP_UNAVAILABLE", "settings.shop", "核验范围包含无效或未授权的店铺，请重新选择")
	}
	key := q.key(l.org, l.client)
	snap, found := l.seen[key]
	if !found {
		snap, err = q.resolve(ctx, l.org, l.client, l.cache)
		if err != nil {
			snap = tkSnapshot{}
		}
		l.seen[key] = snap
	}
	if age := time.Since(snap.At); snap.Source == "fallback" || age < 0 || age >= listingDictionaryTTL || len(snap.Data) == 0 {
		return tkSnapshot{}, dictionaryProblem(label)
	}
	return snap, nil
}

func (l *listingCheck) dictionaries(ctx context.Context, ids []string, cid, shop, warehouse string) (tkSnapshot, tkSnapshot, *listingProblem) {
	group := strings.Join(ids, ",")
	cat, issue := l.read(ctx, "category-metadata", "类目资料", url.Values{"shop_ids": {group}, "site": {"TH"}, "cid": {cid}})
	if issue != nil {
		return cat, tkSnapshot{}, issue
	}
	wh, issue := l.read(ctx, "warehouses", "仓库资料", url.Values{"shop_ids": {group}})
	if issue == nil && !warehouseAvailable(wh.Data, shop, warehouse) {
		issue = problem("WAREHOUSE_INVALID", "settings.warehouse", "本店发货仓库已失效或不可用，请重新选择仓库")
	}
	return cat, wh, issue
}

func (l *listingCheck) brand(ctx context.Context, shop, brand string) *listingProblem {
	if brand == "" || brand == "0" {
		return nil
	}
	snap, issue := l.read(ctx, "brands", "品牌授权资料", url.Values{"shop_id": {shop}})
	if issue != nil {
		return issue
	}
	var b struct {
		BrandList []struct {
			BrandID          json.Number
			AuthorizedStatus string
		}
	}
	if json.Unmarshal(snap.Data, &b) != nil {
		return dictionaryProblem("品牌授权资料")
	}
	for _, row := range b.BrandList {
		if row.BrandID.String() == brand && row.AuthorizedStatus == "AUTHORIZED" {
			return nil
		}
	}
	return problem("BRAND_INVALID", "settings.brand", "未能确认本店品牌授权，请核对所选品牌")
}

func (l *listingCheck) validate(ctx context.Context, shop string, config json.RawMessage) (bool, *listingProblem) {
	var a storedListing
	if json.Unmarshal(config, &a) != nil || a.Config.CID == "" || a.Config.CID != a.Meta.CID || !slices.Contains(a.Meta.Shops, shop) {
		return false, problem("RULES_STALE", "settings.category", "稿内类目或适用店铺不一致，请修正本稿")
	}
	if l.cache == nil {
		return false, dictionaryProblem("店铺资料")
	}
	if !currentShopSales(ctx, l.cache, l.org, l.client, shop, a.Meta.CID, a.Meta.Profiles) {
		return false, problem("SALES_INVALID", "settings.sales", "本店颜色、尺码或 SKU 组合与现有样板不符，请重新匹配销售规格")
	}
	cat, _, issue := l.dictionaries(ctx, a.Meta.Shops, a.Meta.CID, shop, a.Meta.Warehouses[shop])
	if issue != nil {
		return false, issue
	}
	for _, row := range a.Config.Shops {
		if strconv.FormatInt(row.ShopID, 10) == shop {
			if issue := l.brand(ctx, shop, row.BrandID); issue != nil {
				return false, issue
			}
		}
	}
	if issue := productSelectionProblem(cat.Data, a.Config.Attributes); issue != nil {
		return false, issue
	}
	return currentCategoryRequirements(cat.Data, a)
}

func currentCategoryRequirements(data json.RawMessage, a storedListing) (bool, *listingProblem) {
	var response struct {
		CategoryMetadata struct {
			CategoryConfig       map[string]json.RawMessage
			CategorySaleAttrList []productRule
		}
	}
	if json.Unmarshal(data, &response) != nil {
		return false, dictionaryProblem("类目规则")
	}
	rules := response.CategoryMetadata.CategoryConfig
	if ruleEnabled(rules["manufacturerIsRequired"]) || ruleEnabled(rules["responsiblePersonIsRequired"]) || ruleEnabled(rules["eprIsRequired"]) {
		return false, problem("RULES_STALE", "settings.category", "当前类目要求提供制造商、责任人或 EPR 资料，请核实资质")
	}
	if a.Config.COD == "1" && !ruleEnabled(rules["codIsSupported"]) && !ruleEnabled(rules["isSuppCod"]) {
		return false, problem("RULES_STALE", "settings.cod", "当前类目不支持货到付款，请核对配送配置")
	}
	if issue := certificationProblem(rules["productCertifications"], a.Config.Attributes); issue != nil {
		return false, issue
	}
	for _, axis := range response.CategoryMetadata.CategorySaleAttrList {
		if axis.ID != "100000" && axis.ID != "100007" && (ruleEnabled(axis.Mandatory) || slices.Contains(axis.Required, "TH")) {
			return false, problem("SALES_INVALID", "settings.sales", "当前类目要求销售规格「"+axis.label()+"」，请核对店铺方案")
		}
	}
	return ruleEnabled(rules["sizeChartIsRequired"]) || ruleEnabled(rules["isSizeChartMandatory"]), nil
}

// 旧稿在保存之后也可能新增资质要求，按当前选项判断是否触发。
func certificationProblem(raw json.RawMessage, attrs []m.CollectBoxProductAttribute) *listingProblem {
	var certs []struct {
		IsMandatory, IsRequired json.RawMessage
		RequirementConditions   []struct{ AttributeID, AttributeValueID json.Number }
	}
	if len(raw) == 0 {
		return nil
	}
	if json.Unmarshal(raw, &certs) != nil {
		return dictionaryProblem("商品资质要求")
	}
	for _, cert := range certs {
		if ruleEnabled(cert.IsMandatory) || ruleEnabled(cert.IsRequired) {
			return problem("RULES_STALE", "settings.category", "当前类目要求提供商品资质，请核实后再创建")
		}
		for _, cond := range cert.RequirementConditions {
			for _, a := range attrs {
				if cond.AttributeID.String() != a.AttributeID {
					continue
				}
				for _, value := range a.AttributeValues {
					if value.ValueID == cond.AttributeValueID.String() {
						return attributeProblem(a.AttributeID, a.AttributeNameAlias, "所选值需要商品资质，请核实")
					}
				}
			}
		}
	}
	return nil
}

func (l *listingCheck) validatePlan(ctx context.Context, shop string, config json.RawMessage, plan singlePlan) *listingProblem {
	chart, issue := l.validate(ctx, shop, config)
	if issue == nil && chart && plan.chart == uuid.Nil {
		return chartProblem()
	}
	return issue
}

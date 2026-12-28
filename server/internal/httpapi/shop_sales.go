package httpapi

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/redis/go-redis/v9"
	"tapams/server/internal/identity"
	m "tapams/server/internal/miaoshou"
)

// 按组织、妙手账号、店铺、站点、类目和款号隔离。只保留规格与生产编码，图片、金额和库存一律来自新稿。
type saleValue struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}
type shopSales struct {
	Shop   string               `json:"shop"`
	CID    string               `json:"cid"`
	Style  string               `json:"style"`
	Colors map[string]saleValue `json:"colors"`
	Sizes  map[string]saleValue `json:"sizes"`
	Keys   []string             `json:"keys"`
}

var stylePattern = regexp.MustCompile("^[A-Z0-9][A-Z0-9_.-]{0,63}$")
var saleIDPattern = regexp.MustCompile("^[A-Za-z0-9]{1,32}$")
var productionCode = regexp.MustCompile("^[a-z0-9]{1,40}$")

// 仅翻译已知的英文选项。泰语样板保留原文，编号始终来自对应店铺。
var thaiSaleNames = map[string]string{"black": "สีดำ", "white": "สีขาว", "red": "สีแดง", "pink": "สีชมพู", "purple": "สีม่วง", "green": "สีเขียว", "lightgrey": "สีเทาอ่อน", "darkblue": "สีน้ำเงินเข้ม", "darkbrown": "สีน้ำตาลเข้ม", "apricot": "สีแอปริคอต", "lightblue": "สีฟ้าอ่อน", "khaki": "สีกากี", "yellow": "สีเหลือง"}
var thaiSaleText = regexp.MustCompile("[ก-ฮ]")

func saleCode(v string) string {
	return strings.ToLower(strings.NewReplacer(" ", "", "_", "", "-", "").Replace(strings.TrimSpace(v)))
}

// 历史货号使用短横线，新稿使用加号。必须逐行反查两个属性值，不能依赖数组次序或猜测泰语近似色。
func readShopSales(item m.CollectBoxItemDetail, shop int64, style string) (shopSales, error) {
	bad := identity.ErrInput
	var empty shopSales
	if shop <= 0 || item.ShopID != shop || item.Site != "TH" || !stylePattern.MatchString(style) || len(item.SKUPropertyList) != 2 || item.CID == "" {
		return empty, bad
	}
	colors, sizes := map[string]string{}, map[string]string{}
	for _, a := range item.SKUPropertyList {
		dest := colors
		if a.AttrID == "100007" {
			dest = sizes
		} else if a.AttrID != "100000" {
			return empty, bad
		}
		if len(dest) != 0 || len(a.AttrValueList) == 0 {
			return empty, bad
		}
		for _, v := range a.AttrValueList {
			id, name := v.AttrValueID, strings.TrimSpace(v.AttrValue)
			if !saleIDPattern.MatchString(id) || colors[id] != "" || sizes[id] != "" || name == "" || len([]rune(name)) > 100 {
				return empty, bad
			}
			dest[id] = name
		}
	}
	p := shopSales{Shop: strconv.FormatInt(shop, 10), CID: item.CID, Style: style, Colors: map[string]saleValue{}, Sizes: map[string]saleValue{}}
	ids := map[string]string{}
	pairs := map[string]bool{}
	bind := func(dest map[string]saleValue, code, id, name string) bool {
		if !productionCode.MatchString(code) || ids[id] != "" && ids[id] != code || dest[code].ID != "" && dest[code].ID != id {
			return false
		}
		dest[code] = saleValue{id, name}
		ids[id] = code
		return true
	}
	for key, row := range item.SKUMap {
		if row.IsDelete != "" && row.IsDelete != "0" {
			continue
		}
		v := strings.Split(key, ";")
		if len(v) != 4 || v[0] != "" || v[3] != "" {
			return empty, bad
		}
		x, y := v[1], v[2]
		if sizes[x] != "" {
			x, y = y, x
		}
		if colors[x] == "" || sizes[y] == "" {
			return empty, bad
		}
		if strings.HasSuffix(strings.ToLower(colors[x]), "(plain)") || strings.HasSuffix(colors[x], "(ไม่มีลาย)") {
			continue
		}
		sku, _, _ := strings.Cut(row.ItemNum, "+@")
		delimiter := "+"
		if strings.HasPrefix(strings.ToUpper(sku), style+"-") {
			delimiter = "-"
		}
		parts := strings.Split(sku, delimiter)
		if len(parts) != 3 || !strings.EqualFold(parts[0], style) {
			return empty, bad
		}
		c, s := saleCode(parts[1]), saleCode(parts[2])
		name := colors[x]
		if !thaiSaleText.MatchString(name) {
			if saleCode(name) != c || thaiSaleNames[c] == "" {
				return empty, bad
			}
			name = thaiSaleNames[c]
		}
		if pairs[c+":"+s] || !bind(p.Colors, c, x, name) || !bind(p.Sizes, s, y, sizes[y]) || saleCode(strings.Split(sizes[y], "(")[0]) != s {
			return empty, bad
		}
		pairs[c+":"+s] = true
		p.Keys = append(p.Keys, key)
	}
	if len(p.Keys) == 0 {
		return empty, bad
	}
	slices.Sort(p.Keys)
	return p, nil
}

func salesKey(org string, client m.Client, shop int64, cid int64, style string) string {
	return (tkQuery{kind: "shop-sales", site: "TH", shops: []int64{shop}, cid: cid, name: style}).key(org, client)
}
func (p shopSales) statusKey(key string) string {
	raw, _ := json.Marshal(p)
	return fmt.Sprintf("%s:status:%x", key, sha256.Sum256(raw))
}
func loadShopSales(ctx context.Context, cache tkCache, org string, client m.Client, shop, cid int64, style string) (shopSales, string, error) {
	key := salesKey(org, client, shop, cid, style)
	raw, e := cache.load(ctx, key)
	var p shopSales
	if errors.Is(e, redis.Nil) {
		return p, "", nil
	}
	if e != nil || json.Unmarshal(raw, &p) != nil || p.Shop != strconv.FormatInt(shop, 10) || p.CID != strconv.FormatInt(cid, 10) || p.Style != style || len(p.Keys) == 0 {
		return shopSales{}, "", errTKStorage
	}
	status, e := cache.load(ctx, p.statusKey(key))
	if e != nil && !errors.Is(e, redis.Nil) {
		return shopSales{}, "", errTKStorage
	}
	if string(status) == "invalid" {
		return shopSales{}, "invalid", nil
	}
	if string(status) == "verified" {
		return p, "verified", nil
	}
	return p, "matched", nil
}

// 不修改共享的类目字典缓存，也不把其他店铺的样板带给客户端。
func attachShopSales(ctx context.Context, cache tkCache, org string, client m.Client, q tkQuery, style string, reply *tkSnapshot) error {
	style = strings.ToUpper(strings.TrimSpace(style))
	if style == "" || q.kind != "category-metadata" || len(q.shops) == 0 {
		return nil
	}
	if !stylePattern.MatchString(style) {
		return identity.ErrInput
	}
	var data map[string]json.RawMessage
	if json.Unmarshal(reply.Data, &data) != nil || data == nil {
		return errTKStorage
	}
	profiles := map[string]shopSales{}
	states := map[string]string{}
	hints := map[string]string{}
	library := map[string][]salesReference{}
	categories := map[string]map[string]string{}
	for _, shop := range q.shops {
		p, state, e := loadShopSales(ctx, cache, org, client, shop, q.cid, style)
		if e != nil {
			return e
		}
		id := strconv.FormatInt(shop, 10)
		options, cats, err := salesLibrary(ctx, cache, org, client, shop, q.cid, style)
		if err != nil {
			return err
		}
		if len(cats) > 0 {
			categories[id] = cats
		}
		if len(options) > 0 {
			library[id] = options
		}
		if state != "" {
			states[strconv.FormatInt(shop, 10)] = state
		}
		if p.Shop != "" {
			profiles[p.Shop] = p
		}
		if state == "" {
			// 只提示同店已知类目，不下发其他类目的值或自动改类目。
			hint, e := cache.load(ctx, salesKey(org, client, shop, 0, style))
			if e != nil && !errors.Is(e, redis.Nil) {
				return errTKStorage
			}
			if other, err := strconv.ParseInt(string(hint), 10, 64); err == nil && other > 0 && other != q.cid {
				hints[strconv.FormatInt(shop, 10)] = string(hint)
			}
		}
	}
	data["shopSalesOptions"], _ = json.Marshal(library)
	data["shopSalesLibraryCategories"], _ = json.Marshal(categories)
	data["shopSalesCategories"], _ = json.Marshal(hints)
	data["shopSales"], _ = json.Marshal(profiles)
	data["shopSalesStatus"], _ = json.Marshal(states)
	reply.Data, _ = json.Marshal(data)
	return nil
}

func currentShopSales(ctx context.Context, cache tkCache, org string, client m.Client, shop, cid string, profiles map[string]shopSales) bool {
	if profiles == nil {
		return true
	}
	expected, ok := profiles[shop]
	id, e := strconv.ParseInt(shop, 10, 64)
	category, err := strconv.ParseInt(cid, 10, 64)
	if !ok || e != nil || err != nil || !stylePattern.MatchString(expected.Style) {
		return false
	}
	p, _, err := loadShopSales(ctx, cache, org, client, id, category, expected.Style)
	return err == nil && ((p.Shop != "" && reflect.DeepEqual(expected, p)) || knownReference(ctx, cache, org, client, id, category, expected))
}

// 在拼装预检或创建请求之前收窄到一个目标。绝不使用第一家店的规格作为其他店铺的后备值。
func selectShopSales(a *storedListing, d singleDraft, key string) (shopSales, error) {
	var empty shopSales
	if a.Meta.Profiles == nil {
		if len(a.Meta.Keys) > 0 && (a.Meta.SampleShop != key || a.Meta.SampleCID != a.Config.CID) {
			return empty, identity.ErrInput
		}
		return empty, nil
	}
	p, ok := a.Meta.Profiles[key]
	if !ok || p.Shop != key || p.CID != a.Config.CID || !stylePattern.MatchString(p.Style) || p.Style != strings.ToUpper(strings.TrimSpace(d.Base.StyleCode)) || len(p.Keys) == 0 {
		return empty, identity.ErrInput
	}
	var targets []m.CollectBoxDetailShop
	for _, s := range a.Config.Shops {
		if strconv.FormatInt(s.ShopID, 10) == key && s.Site == "TH" {
			targets = append(targets, s)
		}
	}
	if len(targets) != 1 {
		return empty, identity.ErrInput
	}
	a.Config.Shops = targets
	a.Meta.Keys = p.Keys
	a.Config.Props = []m.CollectBoxSKUProperty{{AttrID: "100000", AttrName: "สี"}, {AttrID: "100007", AttrName: "ขนาด"}}
	a.Meta.Choices.Color.Values = map[string]string{}
	a.Meta.Choices.Size.Values = map[string]string{}
	for i, values := range []map[string]saleValue{p.Colors, p.Sizes} {
		selected := a.Meta.Choices.Color.Values
		if i == 1 {
			selected = a.Meta.Choices.Size.Values
		}
		seen := map[string]bool{}
		for _, row := range d.Rows {
			code := row.Color
			if i == 1 {
				code = row.Size
			}
			if selected[code] != "" {
				continue
			}
			v := values[saleCode(code)]
			if !saleIDPattern.MatchString(v.ID) || v.Name == "" || seen[v.ID] {
				return empty, identity.ErrInput
			}
			seen[v.ID] = true
			selected[code] = v.ID
			a.Config.Props[i].AttrValueList = append(a.Config.Props[i].AttrValueList, m.CollectBoxSKUValue{AttrValueID: v.ID, AttrValue: v.Name})
		}
	}
	return p, nil
}

// 只在真实业务回读后标记，网络失败不改变匹配状态。部分颜色的回读不能证明整套规格有效。
func checkSaleReceipt(ctx context.Context, cache tkCache, org string, client m.Client, p shopSales, want, got m.CollectBoxItemDetail, receiptErr error) bool {
	if receiptErr != nil {
		if p.Shop != "" && errors.Is(receiptErr, m.ErrReceiptSaleKey) {
			cid, e := strconv.ParseInt(p.CID, 10, 64)
			if e != nil {
				return false
			}
			key := p.statusKey(salesKey(org, client, want.ShopID, cid, p.Style))
			if e = cache.save(ctx, key, []byte("invalid"), 0); e != nil {
				return false
			}
		}
		return false
	}
	if p.Shop == "" {
		return true
	}
	cid, e := strconv.ParseInt(p.CID, 10, 64)
	if e != nil || p.Shop != strconv.FormatInt(got.ShopID, 10) || p.CID != got.CID {
		return false
	}
	key := p.statusKey(salesKey(org, client, got.ShopID, cid, p.Style))
	equal := len(got.SKUPropertyList) == len(want.SKUPropertyList)
	for _, axis := range want.SKUPropertyList {
		index := slices.IndexFunc(got.SKUPropertyList, func(a m.CollectBoxSKUProperty) bool { return a.AttrID == axis.AttrID })
		if index < 0 || len(axis.AttrValueList) != len(got.SKUPropertyList[index].AttrValueList) {
			equal = false
			break
		}
		for _, v := range axis.AttrValueList {
			if !slices.ContainsFunc(got.SKUPropertyList[index].AttrValueList, func(other m.CollectBoxSKUValue) bool {
				return other.AttrValueID == v.AttrValueID && other.AttrValue == v.AttrValue
			}) {
				equal = false
				break
			}
		}
	}
	if !equal {
		if e := cache.save(ctx, key, []byte("invalid"), 0); e != nil {
			return false
		}
		return false
	}
	if len(want.SKUMap) == len(p.Keys) {
		// 再从本次回读的生产货号反查完整绑定。不将局部或无法解析的回执升级成整店已验证。
		actual, parseErr := readShopSales(got, got.ShopID, p.Style)
		if parseErr != nil || !reflect.DeepEqual(p, actual) {
			return false
		}
		if e := cache.save(ctx, key, []byte("verified"), 0); e != nil {
			return false
		}
	}
	return true
}

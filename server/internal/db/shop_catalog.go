package db

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"reflect"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// 每次保存追加一个款式级配置版本。已排队的任务可继续按原版本生成，不修改生产资料和历史稿。
type ShopCatalog struct {
	Revision  int           `json:"revision"`
	Shops     []ShopProduct `json:"shops"`
	Templates []ShopProduct `json:"templates"`
}

func ValidTHB(value string) bool {
	return shopAmount.MatchString(value) && strings.Trim(value, "0.") != ""
}

type ShopProduct struct {
	Scheme      string              `json:"scheme,omitempty"`
	SalesRef    string              `json:"sales_ref,omitempty"`
	Layout      []ShopDetailBlock   `json:"layout,omitempty"`
	OmitImages  bool                `json:"omit_template_images,omitempty"`
	Shop        string              `json:"shop"`
	Name        string              `json:"name"`
	Template    uuid.UUID           `json:"template,omitzero"` // 可选默认套图，实际套图由本次组合确定。
	Chart       string              `json:"chart"`
	Title       string              `json:"title,omitempty"` // 兼容旧版本，发布稿独立生成标题。
	Description string              `json:"description"`
	CID         string              `json:"cid"`
	Attributes  map[string][]string `json:"attributes"`
	Colors      []string            `json:"colors"`
	Sizes       []string            `json:"sizes"`
	Warehouse   string              `json:"warehouse"`
	Brand       string              `json:"brand"`
	COD         bool                `json:"cod"`
	Cost        string              `json:"cost"`
	Price       string              `json:"price"`
	CostTHB     string              `json:"costTHB,omitempty"`
	PriceTHB    string              `json:"priceTHB,omitempty"`
	Stock       int                 `json:"stock"`
	Weight      int                 `json:"weight"`
	Length      int                 `json:"length"`
	Width       int                 `json:"width"`
	Height      int                 `json:"height"`
	Plan        string              `json:"plan,omitempty"`
	Inherit     []string            `json:"inherit,omitempty"`
	Source      *ShopReference      `json:"source,omitempty"`
}

type ShopReference struct {
	Detail string   `json:"detail"`
	Title  string   `json:"title"`
	Notes  string   `json:"notes"`
	Prices []string `json:"prices"`
	Stocks []int    `json:"stocks"`
	Count  int      `json:"count"`
	Review []string `json:"review"`
}

type ShopLink struct {
	Targets  []string  `json:"targets,omitempty"` // 仅记录默认投递方案，不授予任何店铺权限。
	Scheme   string    `json:"scheme,omitempty"`
	Shop     string    `json:"shop"`
	Group    uuid.UUID `json:"group"`
	Revision int       `json:"revision"`
	Name     string    `json:"name"`
}

func (p ShopProduct) SchemeKey() string {
	if p.Scheme == "" {
		return p.Shop
	}
	return p.Shop + ":" + p.Scheme
}

func sameOptions(a, b []string) bool {
	return len(a) == len(b) && len(a) > 0 && slices.Equal(sortedOptions(a), sortedOptions(b))
}

func sortedOptions(values []string) []string {
	v := slices.Clone(values)
	slices.Sort(v)
	return v
}

// 不同颜色顺序不影响 SKU 的语义。每店只允许一套默认方案。
func (c ShopCatalog) validTargets(base ShopProduct, keys []string) bool {
	if len(keys) > 100 || keys[0] != base.SchemeKey() {
		return false
	}
	seen := map[string]bool{}
	for _, key := range keys {
		i := slices.IndexFunc(c.Shops, func(p ShopProduct) bool { return p.SchemeKey() == key })
		if i < 0 {
			return false
		}
		p := c.Shops[i]
		if seen[p.Shop] || !p.valid(false) || base.CID != p.CID || base.Chart != p.Chart || !sameOptions(base.Colors, p.Colors) || !sameOptions(base.Sizes, p.Sizes) {
			return false
		}
		seen[p.Shop] = true
	}
	return true
}

func catalogPrefix(style uuid.UUID) string { return "store-catalog:" + style.String() + ":" }

func (q *Queries) ShopCatalog(ctx context.Context, org, style uuid.UUID, revision int) (ShopCatalog, error) {
	var raw []byte
	out := ShopCatalog{Shops: []ShopProduct{}, Templates: []ShopProduct{}}
	err := q.db.QueryRow(ctx, `SELECT selection FROM app.batches
 WHERE org_id=$1 AND kind='shop_sync' AND request_key LIKE $2||'%'
 AND ($3::int=0 OR request_key=$2||$3::int::text)
 ORDER BY (selection->>'revision')::int DESC LIMIT 1`, org, catalogPrefix(style), revision).Scan(&raw)
	if errors.Is(err, pgx.ErrNoRows) && revision == 0 {
		return out, nil
	}
	if err != nil {
		return out, err
	}
	if err = json.Unmarshal(raw, &out); err != nil {
		return out, err
	}
	// 读取现有配置和生成发布稿走同一条解析路径，不重写旧批次或手动调整各店资料。
	return out, q.resolveShopTemplates(ctx, org, style, &out)
}

func (q *Queries) resolveShopTemplates(ctx context.Context, org, style uuid.UUID, c *ShopCatalog) error {
	bindings, err := q.CatalogTemplateBindings(ctx, org, style)
	if err != nil {
		return err
	}
	current := make(map[uuid.UUID]uuid.UUID, len(bindings))
	for _, b := range bindings {
		current[b.Previous] = b.Current
	}
	for _, list := range [][]ShopProduct{c.Templates, c.Shops} {
		for i := range list {
			if id, ok := current[list[i].Template]; ok {
				list[i].Template = id
			}
		}
	}
	return nil
}

var shopNumber = regexp.MustCompile("^[1-9][0-9]{0,19}$")
var shopAmount = regexp.MustCompile("^(0|[1-9][0-9]{0,7})([.][0-9]{1,2})?$")

func validSelection(group []string) bool {
	if len(group) == 0 || len(group) > 100 {
		return false
	}
	seen := make(map[string]bool)
	for _, id := range group {
		if id == "" || len(id) > 128 || seen[id] {
			return false
		}
		seen[id] = true
	}
	return true
}

func (p ShopProduct) valid(plan bool) bool {
	if !p.validDetail() || plan && (p.Scheme != "" || p.SalesRef != "") {
		return false
	}
	if p.Scheme != "" {
		if id, err := uuid.Parse(p.Scheme); err != nil || id == uuid.Nil || id.String() != p.Scheme {
			return false
		}
	}
	if p.SalesRef != "" && !salesRefPattern.MatchString(p.SalesRef) {
		return false
	}
	if p.Chart != "" {
		if _, err := uuid.Parse(p.Chart); err != nil {
			return false
		}
	}
	if !plan && (!shopNumber.MatchString(p.Shop) || !shopNumber.MatchString(p.Warehouse) || p.Brand != "0" && !shopNumber.MatchString(p.Brand)) {
		return false
	}
	if strings.TrimSpace(p.Name) == "" || utf8.RuneCountInString(p.Name) > 120 || !shopNumber.MatchString(p.CID) || !validSelection(p.Colors) || !validSelection(p.Sizes) {
		return false
	}
	if utf8.RuneCountInString(p.Title) > 255 || strings.TrimSpace(p.Description) == "" || utf8.RuneCountInString(p.Description) > 10000 || p.Stock < 0 || p.Stock > 99999999 {
		return false
	}
	for _, n := range []int{p.Weight, p.Length, p.Width, p.Height} {
		if n < 1 || n > 100000 {
			return false
		}
	}
	if p.PriceTHB != "" && !ValidTHB(p.PriceTHB) || p.CostTHB != "" && !ValidTHB(p.CostTHB) {
		return false
	}
	for _, v := range []string{p.Price, p.Cost} {
		n, e := strconv.ParseFloat(v, 64)
		if e != nil || n <= 0 || !shopAmount.MatchString(v) {
			return false
		}
	}
	for k, vs := range p.Attributes {
		if !shopNumber.MatchString(k) || len(vs) > 0 && !validSelection(vs) {
			return false
		}
	}
	return true
}

// 只允许引用通用字段，仓库、品牌、样板来源与销售规格编号始终属于目标店。
func (c *ShopCatalog) resolve() bool {
	if len(c.Shops) > 200 || len(c.Templates) > 100 || c.Revision < 0 || c.Revision > 1000000 {
		return false
	}
	plans := map[string]ShopProduct{}
	for _, v := range c.Templates {
		if _, err := uuid.Parse(v.Shop); err != nil || plans[v.Shop].Shop != "" || !v.valid(true) || v.Source != nil || v.Plan != "" || v.Warehouse != "" || v.Brand != "" {
			return false
		}
		plans[v.Shop] = v
	}
	seen := map[string]bool{}
	for i := range c.Shops {
		p := &c.Shops[i]
		key := p.Shop + ":" + p.Scheme
		if seen[key] {
			return false
		}
		seen[key] = true
		t, ok := plans[p.Plan]
		if !ok && (p.Plan != "" || len(p.Inherit) > 0) {
			return false
		}
		for _, k := range p.Inherit {
			switch k {
			case "title":
				continue // 旧配置中的标题不再跟随模板。
			case "text", "description":
				p.Description, p.Layout, p.OmitImages = t.Description, t.Layout, t.OmitImages
			case "category":
				p.CID, p.Attributes = t.CID, t.Attributes
			case "variants":
				p.Colors, p.Sizes = t.Colors, t.Sizes
			case "images":
				p.Template, p.Chart = t.Template, t.Chart
			case "pricing":
				p.Cost, p.Price, p.Stock = t.Cost, t.Price, t.Stock
				p.CostTHB, p.PriceTHB = t.CostTHB, t.PriceTHB
			case "shipping":
				p.Weight, p.Length, p.Width, p.Height, p.COD = t.Weight, t.Length, t.Width, t.Height, t.COD
			default:
				return false
			}
		}
		if !p.valid(false) {
			return false
		}
	}
	return true
}

var ErrCatalogShopUnavailable = errors.New("店铺不可用，无法新增或修改刊登方案")

// 整款保存会带上所有店铺。按当前款式已保存的有效值核对不可用店铺，
// 避免公共模板修改被拦截，也不能通过改动模板继承项间接改写该店的资料。
func (c ShopCatalog) checkShopChanges(prior ShopCatalog, canChange func(string) bool) error {
	previous := make(map[string]ShopProduct, len(prior.Shops))
	for _, p := range prior.Shops {
		previous[p.SchemeKey()] = p
	}
	for _, p := range c.Shops {
		key := p.SchemeKey()
		old, exists := previous[key]
		if !canChange(p.Shop) {
			if !exists {
				return ErrCatalogShopUnavailable
			}
			// 兼容客户端清除已弃用的标题及旧关联标记，实际图文、价格、规格等必须相同。
			if p.Title == "" {
				old.Title = ""
			}
			if p.Plan == "" && len(p.Inherit) == 0 {
				old.Plan, old.Inherit = "", nil
			}
			if !reflect.DeepEqual(old, p) {
				return ErrCatalogShopUnavailable
			}
		}
		delete(previous, key)
	}
	if len(previous) > 0 {
		return pgx.ErrNoRows
	}
	return nil
}

func (q *Queries) AppendShopCatalog(ctx context.Context, org, member, style uuid.UUID, c ShopCatalog, canChange func(string) bool) (ShopCatalog, error) {
	if !c.resolve() {
		return c, pgx.ErrNoRows
	}
	if err := q.resolveShopTemplates(ctx, org, style, &c); err != nil {
		return c, err
	}
	prior, err := q.ShopCatalog(ctx, org, style, 0)
	if err != nil {
		return c, err
	}
	if prior.Revision != c.Revision {
		return c, pgx.ErrNoRows
	}
	if err = c.checkShopChanges(prior, canChange); err != nil {
		return c, err
	}
	c.Revision++
	raw, err := json.Marshal(c)
	if err != nil {
		return c, err
	}
	sum := sha256.Sum256(raw)
	tag, err := q.db.Exec(ctx, `INSERT INTO app.batches(id,org_id,kind,request_key,request_hash,created_by,selection,state,finished_at)
 SELECT gen_random_uuid(),$1,'shop_sync',$2,$3,$4,$5,'succeeded',now()
 FROM app.styles s WHERE s.org_id=$1 AND s.id=$6 AND s.archived_at IS NULL
 AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(($5::jsonb->'shops') || ($5::jsonb->'templates')) x
 WHERE x ? 'template' AND NOT EXISTS (SELECT 1 FROM app.template_sets ts JOIN app.template_versions tv ON tv.org_id=ts.org_id AND tv.set_id=ts.id
 WHERE ts.org_id=s.org_id AND ts.style_id=s.id AND ts.archived_at IS NULL AND tv.id=(x->>'template')::uuid))
 ON CONFLICT(org_id,request_key) DO NOTHING`, org, catalogPrefix(style)+strconv.Itoa(c.Revision), sum[:], member, raw, style)
	if err == nil && tag.RowsAffected() != 1 {
		err = pgx.ErrNoRows
	}
	return c, err
}

func (c ShopCatalog) snapshot(raw json.RawMessage, d Draft) (json.RawMessage, []string, error) {
	link := d.ShopProduct
	for _, p := range c.Shops {
		if p.Shop != link.Shop || p.Scheme != link.Scheme {
			continue
		}
		// SaveDraft 已核验实际套图归属、当前版本和图位，店铺的默认套图不限制本次选择。
		if link.Group == uuid.Nil || c.Revision != link.Revision || d.Template == uuid.Nil || !slices.Equal(p.Colors, d.Colors) || !p.valid(false) {
			break
		}
		if len(link.Targets) > 0 && !c.validTargets(p, link.Targets) {
			break
		}
		var base map[string]interface{}
		decoder := json.NewDecoder(bytes.NewReader(raw))
		decoder.UseNumber()
		if err := decoder.Decode(&base); err != nil {
			return nil, nil, err
		}
		style, ok := base["style"].(map[string]interface{})
		if !ok {
			break
		}
		attrs, _ := style["attributes"].(map[string]interface{})
		if attrs == nil {
			attrs = map[string]interface{}{}
		}
		delete(attrs, "miaoshou_metadata")
		delete(attrs, "option_prices")
		if p.Chart != "" && (d.SizeChart == nil || d.SizeChart.Asset == nil || d.SizeChart.Asset.String() != p.Chart) {
			break
		}
		attrs["miaoshou"] = map[string]interface{}{"cid": p.CID, "isCodOpen": p.COD}
		axis := func(id string) interface{} { return map[string]interface{}{"attr": id, "values": map[string]string{}} }
		brand := p.Brand
		if brand == "0" {
			brand = ""
		}
		attrs["pending_tk"] = map[string]interface{}{"version": 2, "cid": p.CID, "shop_ids": []string{p.Shop}, "stock": p.Stock, "cod": p.COD,
			"warehouses": map[string]string{p.Shop: p.Warehouse}, "values": map[string]map[string]string{p.Shop: {"brand": brand, "manufacturer": "", "person": ""}},
			"choices": map[string]interface{}{"product": p.Attributes, "color": axis("100000"), "size": axis("100007")}}
		if p.SalesRef != "" {
			attrs["pending_tk"].(map[string]interface{})["sales_ref"] = p.SalesRef
		}
		if len(p.Layout) > 0 {
			detail, err := p.draftDetail(d)
			if err != nil {
				return nil, nil, err
			}
			attrs["product_detail"] = detail
		}

		// 未指定店铺泰铢价时继承本次选用的商品版本，旧稿快照保持不变。
		logistics, _ := style["logistics"].(map[string]interface{})
		priceTHB, costTHB := p.PriceTHB, p.CostTHB
		if priceTHB == "" || len(link.Targets) > 0 {
			priceTHB = ""
			if style["currency"] == "THB" {
				basePrice, _ := style["price"].(json.Number)
				priceTHB = basePrice.String()
				if strings.Contains(priceTHB, ".") {
					priceTHB = strings.TrimRight(strings.TrimRight(priceTHB, "0"), ".")
				}
			} else {
				priceTHB, _ = logistics["priceTHB"].(string)
			}
		}
		if len(link.Targets) > 0 {
			// 单独冻结原商品的泰铢价，其他店不能继承首店的覆盖价。
			base["delivery_price_thb"] = priceTHB
			if p.PriceTHB != "" {
				priceTHB = p.PriceTHB
			}
		}
		if costTHB == "" {
			costTHB, _ = logistics["originPriceTHB"].(string)
		}
		style["logistics"] = map[string]interface{}{"priceTHB": priceTHB, "originPriceTHB": costTHB, "originPrice": json.Number(p.Cost), "originCurrency": "CNY", "packageLength": p.Length, "packageWidth": p.Width, "packageHeight": p.Height}
		style["attributes"], style["category_id"], style["price"], style["currency"], style["weight_g"] = attrs, p.CID, json.Number(p.Price), "CNY", p.Weight
		base["name"] = p.Name
		result, err := json.Marshal(base)
		return result, p.Sizes, err
	}
	return nil, nil, pgx.ErrNoRows
}

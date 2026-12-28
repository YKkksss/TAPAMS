package db

import (
	"encoding/json"
	"github.com/google/uuid"
	"testing"
)

func TestShopVersionDetail(t *testing.T) {
	id := uuid.New()
	p := ShopProduct{Shop: "11", Name: "衣服", Warehouse: "90", Brand: "0", Title: "泰语标题", Description: "原描述", Template: uuid.New(), CID: "12", Colors: []string{"black"}, Sizes: []string{"100"}, Price: "18", Cost: "10", Weight: 100, Width: 1, Height: 2, Length: 3}
	q := p
	q.CID = "13"
	q.Scheme = uuid.NewString()
	q.Description = "衣服 {print_code}"
	q.Layout = []ShopDetailBlock{{Kind: "p", Runs: []ShopDetailRun{{Text: q.Description, Bold: true}}}, {Kind: "asset", ID: id.String()}, {Kind: "template"}}
	cat := ShopCatalog{Revision: 1, Shops: []ShopProduct{p, q}}
	if !cat.resolve() {
		t.Fatal("同店不同方案应可保存")
	}
	d := Draft{Code: "120", Description: "衣服 120", ShopProduct: &ShopLink{Shop: "11", Scheme: q.Scheme, Revision: 1, Group: uuid.New()}, Colors: q.Colors, Template: q.Template, ProductDetail: &DraftProductDetail{AssetIDs: []uuid.UUID{id}}}
	raw := json.RawMessage(`{"style":{"attributes":{}}}`)
	got, _, e := cat.snapshot(raw, d)
	var parsed struct {
		Style struct {
			Attributes struct {
				Detail struct{ Layout []ShopDetailBlock } `json:"product_detail"`
			}
		}
	}
	if e != nil || json.Unmarshal(got, &parsed) != nil || len(parsed.Style.Attributes.Detail.Layout) != 3 || parsed.Style.Attributes.Detail.Layout[0].Runs[0].Text != d.Description || !parsed.Style.Attributes.Detail.Layout[0].Runs[0].Bold || q.Layout[0].Runs[0].Text != q.Description {
		t.Fatal("描述快照或印花替换异常", e)
	}
	d.ProductDetail.AssetIDs = nil
	if _, _, e = cat.snapshot(raw, d); e == nil {
		t.Fatal("未拒绝缺图")
	}
	plan := p
	plan.Shop, plan.Warehouse, plan.Brand = uuid.NewString(), "", ""
	plan.OmitImages = true
	plan.Layout = []ShopDetailBlock{{Kind: "p", Runs: []ShopDetailRun{{Text: p.Description}}}}
	cat.Templates = []ShopProduct{plan}
	cat.Shops[1].Plan, cat.Shops[1].Inherit = plan.Shop, []string{"description"}
	if !cat.resolve() || !cat.Shops[1].OmitImages {
		t.Fatal("未继承关闭模板详情图的设置")
	}
	d.Description = p.Description
	detail, err := cat.Shops[1].draftDetail(d)
	if err != nil || detail["omit_template_images"] != true {
		t.Fatal("快照丢失开关", err)
	}
	plan.Layout = append(plan.Layout, ShopDetailBlock{Kind: "template"})
	if plan.validDetail() {
		t.Fatal("不能同时关闭并保留模板图位")
	}
	d.ShopProduct.Scheme = uuid.NewString()
	if _, _, e = cat.snapshot(raw, d); e == nil {
		t.Fatal("未拒绝错误方案")
	}
	cat.Shops = append(cat.Shops, q)
	if cat.resolve() {
		t.Fatal("重复方案")
	}
}

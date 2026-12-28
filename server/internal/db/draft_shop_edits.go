package db

import (
	"slices"
	"strings"
	"unicode/utf8"
)

// 仅本稿的差异。键是原始关联的店号及方案号，不接收外部商品体或跨店规格 ID。
type DraftShopEdit struct {
	Title       string                   `json:"title_th,omitempty"`
	Description string                   `json:"description_th,omitempty"`
	Attributes  *map[string][]string     `json:"attributes,omitempty"`
	Warehouse   string                   `json:"warehouse,omitempty"`
	Brand       string                   `json:"brand,omitempty"`
	SalesRef    string                   `json:"sales_ref,omitempty"`
	COD         *bool                    `json:"cod,omitempty"`
	Stock       *int                     `json:"stock,omitempty"`
	Weight      int                      `json:"weight,omitempty"`
	Length      int                      `json:"length,omitempty"`
	Width       int                      `json:"width,omitempty"`
	Height      int                      `json:"height,omitempty"`
	Overrides   map[string]DraftOverride `json:"overrides,omitempty"`
}

type DraftShopEdits map[string]DraftShopEdit

func (edits DraftShopEdits) validFor(link *ShopLink, skus map[string]bool) bool {
	if link == nil || len(edits) > 100 {
		return false
	}
	for key, edit := range edits {
		if !slices.Contains(link.Targets, key) || !validOverrides(edit.Overrides) {
			return false
		}
		for sku := range edit.Overrides {
			if !skus[sku] {
				return false
			}
		}
		if edit.Title != "" || edit.Description != "" {
			n := utf8.RuneCountInString(strings.TrimSpace(edit.Title))
			if n < 25 || utf8.RuneCountInString(edit.Title) > 255 || strings.TrimSpace(edit.Description) == "" || utf8.RuneCountInString(edit.Description) > 10000 {
				return false
			}
		}
		if edit.Stock != nil && (*edit.Stock < 0 || *edit.Stock > 99999999) || edit.Weight < 0 || edit.Weight > 100000 ||
			edit.Warehouse != "" && !shopNumber.MatchString(edit.Warehouse) || edit.Brand != "" && edit.Brand != "0" && !shopNumber.MatchString(edit.Brand) ||
			edit.SalesRef != "" && !salesRefPattern.MatchString(edit.SalesRef) {
			return false
		}
		for _, n := range []int{edit.Length, edit.Width, edit.Height} {
			if n < 0 || n > 1000 {
				return false
			}
		}
		if edit.Attributes != nil {
			for k, ids := range *edit.Attributes {
				if !shopNumber.MatchString(k) || !validSelection(ids) {
					return false
				}
			}
		}
	}
	return true
}

// 只修改用于本次投递的副本。类目、颜色、尺码与成品所属方案不能被替换。
func (e DraftShopEdit) Apply(p ShopProduct) ShopProduct {
	if e.Attributes != nil {
		p.Attributes = *e.Attributes
	}
	if e.Warehouse != "" {
		p.Warehouse = e.Warehouse
	}
	if e.Brand != "" {
		p.Brand = e.Brand
	}
	if e.SalesRef != "" {
		p.SalesRef = e.SalesRef
	}
	if e.COD != nil {
		p.COD = *e.COD
	}
	if e.Stock != nil {
		p.Stock = *e.Stock
	}
	if e.Weight > 0 {
		p.Weight = e.Weight
	}
	if e.Length > 0 {
		p.Length = e.Length
	}
	if e.Width > 0 {
		p.Width = e.Width
	}
	if e.Height > 0 {
		p.Height = e.Height
	}
	return p
}

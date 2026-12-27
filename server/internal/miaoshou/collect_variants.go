package miaoshou

import (
	"errors"
	"fmt"
	"strings"
)

// 销售值 ID 可能是妙手内部标识。只匹配同店同类目已返回的键，不根据名称推算 ID。
func MatchSaleKey(rows map[string]CollectBoxSKU, colorID, sizeID string) (string, error) {
	if colorID == "" || sizeID == "" || colorID == sizeID || strings.ContainsAny(colorID+sizeID, "; \r\n\t") {
		return "", errors.New("销售规格标识无效")
	}
	a := ";" + colorID + ";" + sizeID + ";"
	b := ";" + sizeID + ";" + colorID + ";"
	_, hasA := rows[a]
	_, hasB := rows[b]
	if hasA == hasB {
		return "", fmt.Errorf("销售组合缺失或重复：%s / %s", colorID, sizeID)
	}
	if hasA {
		return a, nil
	}
	return b, nil
}

type SaleColor struct {
	Name    string
	Code    string
	Picture string
}

// 只从样板取得已验证的销售规格映射，不继承原图、原库存、其他店铺或旧商品的身份。
func BindSaleRows(sample CollectBoxItemDetail, shop int64, cid, style, printCode string, colors []SaleColor, sizes []string, price CollectBoxSKU) ([]CollectBoxSKUProperty, map[string]CollectBoxSKU, error) {
	if sample.Site != "TH" || sample.ShopID != shop || shop <= 0 || cid == "" || cid != sample.CID || len(sample.SKUPropertyList) != 2 || len(colors) == 0 || len(sizes) == 0 || style == "" || printCode == "" {
		return nil, nil, errListing
	}
	axes := append([]CollectBoxSKUProperty(nil), sample.SKUPropertyList...)
	if axes[0].AttrID != "100000" || axes[1].AttrID != "100007" {
		return nil, nil, errListing
	}
	values := [2]map[string]CollectBoxSKUValue{}
	for i, a := range axes {
		values[i] = map[string]CollectBoxSKUValue{}
		for _, v := range a.AttrValueList {
			if _, ok := values[i][v.AttrValue]; ok || v.AttrValueID == "" {
				return nil, nil, errListing
			}
			v.ImgURL = ""
			values[i][v.AttrValue] = v
		}
		axes[i].AttrValueList = nil
	}
	for _, size := range sizes {
		value, ok := values[1][size]
		if !ok {
			return nil, nil, errListing
		}
		axes[1].AttrValueList = append(axes[1].AttrValueList, value)
	}
	rows := map[string]CollectBoxSKU{}
	seen := map[string]bool{}
	for _, color := range colors {
		v, ok := values[0][color.Name]
		if !ok || color.Code == "" || !httpsPicture(color.Picture) || len(color.Picture) > 255 {
			return nil, nil, errListing
		}
		v.ImgURL = color.Picture
		axes[0].AttrValueList = append(axes[0].AttrValueList, v)
		for _, size := range axes[1].AttrValueList {
			key, e := MatchSaleKey(sample.SKUMap, v.AttrValueID, size.AttrValueID)
			if e != nil {
				return nil, nil, e
			}
			row := price
			row.ItemNum = style + "+" + color.Code + "+" + size.AttrValue + "+@" + printCode
			if seen[row.ItemNum] || len(row.ItemNum) > 50 || strings.ContainsAny(row.ItemNum, " \r\n\t") {
				return nil, nil, errListing
			}
			seen[row.ItemNum] = true
			if _, exists := rows[key]; exists {
				return nil, nil, errListing
			}
			rows[key] = row
		}
	}
	return axes, rows, nil
}

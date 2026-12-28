package miaoshou

import (
	"context"
	"encoding/json"
	"errors"
	"reflect"
	"slices"
	"strconv"
	"strings"
)

// 写入响应不能复用读取接口对空状态的兼容规则。
func writeAccepted(result, code string) bool {
	return strings.EqualFold(result, "success") && (strings.EqualFold(code, "success") || code == "0" || code == "")
}

// 仅针对已确认同店同稿的组合键差异，网络、库存、金额错误不能作为规格失效依据。
var ErrReceiptSaleKey = errors.New("回读 SKU 规格组合有差异")

// 妙手可能补回未选的空字段，逐项核对已选 ID 集合，不依赖名称、顺序或总数。
func sameProductAttributes(want, got []CollectBoxProductAttribute) bool {
	index := func(attrs []CollectBoxProductAttribute) map[string]map[string]bool {
		out := map[string]map[string]bool{}
		for _, a := range attrs {
			if len(a.AttributeValues) == 0 {
				continue
			}
			if a.AttributeID == "" || out[a.AttributeID] != nil {
				return nil
			}
			values := map[string]bool{}
			for _, v := range a.AttributeValues {
				if v.ValueID == "" || values[v.ValueID] {
					return nil
				}
				values[v.ValueID] = true
			}
			out[a.AttributeID] = values
		}
		return out
	}
	a, b := index(want), index(got)
	return a != nil && b != nil && reflect.DeepEqual(a, b)
}

type CollectReceipt struct {
	DetailID int64
	ShopID   int64
	Title    string
	CID      string
	SKUCount int
	Expected *CollectBoxItemDetail
}

func (c Client) VerifyCollectReceipt(ctx context.Context, expected CollectReceipt) (CollectBoxItemDetail, error) {
	var empty CollectBoxItemDetail
	if expected.ShopID <= 0 || expected.DetailID <= 0 || expected.Title == "" || expected.CID == "" || expected.SKUCount < 1 {
		return empty, errors.New("缺少采集箱核验依据")
	}
	raw, err := c.GetShopCollectItemInfo(ctx, expected.DetailID, expected.ShopID)
	if err != nil {
		return empty, err
	}
	var data struct {
		Shops []int64              `json:"claimToShopIds"`
		Info  CollectBoxItemDetail `json:"shopCollectItemInfo"`
	}
	if json.Unmarshal(raw, &data) != nil {
		return empty, errors.New("采集箱详情结构无法确认")
	}
	item := data.Info
	if item.ShopID != expected.ShopID || item.DetailID != expected.DetailID || item.Site != "TH" || len(data.Shops) != 1 || data.Shops[0] != expected.ShopID {
		return empty, errors.New("采集箱店铺或挂载范围不匹配")
	}
	if item.Title != expected.Title || item.CID != expected.CID || len(item.SKUMap) != expected.SKUCount {
		return empty, errors.New("采集箱标题、类目或销售行数有差异")
	}
	if want := expected.Expected; want != nil {
		if !sameProductAttributes(want.ProductAttributes, item.ProductAttributes) {
			return empty, errors.New("回读产品属性或选项编号不一致")
		}
		if item.EditModel != want.EditModel || item.Weight != want.Weight || item.PackageLength != want.PackageLength || item.PackageWidth != want.PackageWidth || item.PackageHeight != want.PackageHeight {
			return empty, errors.New("回读图片、属性或包装有差异")
		}
		if !slices.Equal(item.ImgURLs, want.ImgURLs) || item.SizeChart != want.SizeChart || item.Notes != want.Notes {
			return empty, errors.New("回读主图、尺码图或商品详情有差异")
		}
		for _, axis := range want.SKUPropertyList {
			for _, value := range axis.AttrValueList {
				if value.ImgURL == "" {
					continue
				}
				if !slices.ContainsFunc(item.SKUPropertyList, func(actual CollectBoxSKUProperty) bool {
					return actual.AttrID == axis.AttrID && slices.ContainsFunc(actual.AttrValueList, func(v CollectBoxSKUValue) bool {
						return v.AttrValueID == value.AttrValueID && v.ImgURL == value.ImgURL
					})
				}) {
					return empty, errors.New("回读选色图与规格不一致")
				}
			}
		}
		key := strconv.FormatInt(expected.ShopID, 10)
		for k, v := range want.SKUMap {
			actual, ok := item.SKUMap[k]
			if !ok {
				return empty, ErrReceiptSaleKey
			}
			if v.ItemNum != actual.ItemNum || v.Stock != actual.Stock || v.Price != actual.Price || v.OriginPrice != actual.OriginPrice || v.PriceIncludeVAT != actual.PriceIncludeVAT {
				return empty, errors.New("回读规格、货号、价格或库存有差异")
			}
			for warehouse, stock := range v.ShopIDToWarehouseIDAndStockMap[key] {
				if actual.ShopIDToWarehouseIDAndStockMap[key][warehouse] != stock {
					return empty, errors.New("回读仓库有差异")
				}
			}
		}
	}
	return item, nil
}

// UploadProductPicture 仅接受服务端为本次稿件资产签发的临时地址。
func (c Client) UploadProductPicture(ctx context.Context, source string) (PictureReceipt, error) {
	var result PictureResult
	if !httpsPicture(source) {
		return PictureReceipt{}, errMediaDenied
	}
	if err := c.doSignedJSON(ctx, "/open/v1/product/picture/picture_space/upload_picture_link", PictureRequest{URL: source, Scene: "product"}, &result); err != nil {
		if detail := UnavailableDetail(err); detail != "" {
			return PictureReceipt{}, errors.Join(errMediaUnknown, err)
		}
		return PictureReceipt{}, errMediaUnknown
	}
	p := result.Data
	if !writeAccepted(result.Result, result.Code) || p.ID <= 0 || !httpsPicture(p.Path) || p.Path == source || p.Width < 1 || p.Height < 1 || strings.ContainsAny(p.Path, "?#") {
		return PictureReceipt{}, errMediaUnknown
	}
	return p, nil
}

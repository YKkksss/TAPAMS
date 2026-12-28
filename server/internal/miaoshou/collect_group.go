package miaoshou

import (
	"context"
	"fmt"
	"maps"
	"math"
	"strconv"
	"strings"
)

// SharedCollectRequest 使用一套公共商品资料；各店规格 ID 可以不同，按生产货号对齐仓库库存。
// 535697715 的 itemDetail 是站点资料。只修改创建用的副本，逐店保存、核验仍使用 shop 模式。
func SharedCollectRequest(items []CollectBoxItemDetail) (CollectBoxCreateRequest, error) {
	var req CollectBoxCreateRequest
	if len(items) < 2 || len(items) > 100 {
		return req, ErrUnavailable
	}
	base := items[0]
	base.EditModel, base.ShopID, base.Site, base.CollectBoxDetailShopList = "site", 0, "TH", nil
	base.SKUMap = maps.Clone(base.SKUMap)
	keys := make(map[string]string, len(base.SKUMap))
	for key, row := range base.SKUMap {
		if key == "" || row.ItemNum == "" || keys[row.ItemNum] != "" {
			return req, fmt.Errorf("合并失败，首店 SKU 缺少规格键或生产货号重复")
		}
		keys[row.ItemNum] = key
		// 站点库存是该货号在所有目标店铺的仓库合计，不能沿用首店库存。
		row.Stock = 0
		row.ShopIDToWarehouseIDAndStockMap = make(map[string]map[string]string, len(items))
		base.SKUMap[key] = row
	}
	if len(keys) == 0 {
		return req, fmt.Errorf("合并失败，首店缺少 SKU")
	}
	seen := map[int64]bool{}
	for _, item := range items {
		id := item.ShopID
		if id <= 0 || seen[id] || strings.TrimSpace(item.Title) == "" || item.CID != base.CID || item.DetailID != 0 ||
			item.EditModel != "shop" || len(item.CollectBoxDetailShopList) != 1 || len(item.SKUMap) != len(keys) {
			return req, fmt.Errorf("店铺 %d 的标题、类目、编辑模式或 SKU 数量无法合并", id)
		}
		shop := item.CollectBoxDetailShopList[0]
		if shop.ShopID != id || shop.Site != "TH" {
			return req, fmt.Errorf("店铺 %d 的站点或店铺资料不一致", id)
		}
		if normalizedBrand(shop.BrandID) != normalizedBrand(base.BrandID) {
			// 品牌不一致时只在各店资料指定品牌，避免首店品牌套用到其他店。
			base.BrandID = ""
		}
		seen[id] = true
		req.ShopIDs = append(req.ShopIDs, id)
		base.CollectBoxDetailShopList = append(base.CollectBoxDetailShopList, shop)
		sid := strconv.FormatInt(id, 10)
		for _, row := range item.SKUMap {
			key := keys[row.ItemNum]
			merged := base.SKUMap[key]
			stock := row.ShopIDToWarehouseIDAndStockMap[sid]
			if key == "" || len(stock) == 0 || merged.ShopIDToWarehouseIDAndStockMap[sid] != nil {
				return req, fmt.Errorf("店铺 %d 的生产货号或仓库库存无法对应", id)
			}
			total := 0
			for warehouse, value := range stock {
				n, err := strconv.Atoi(value)
				if warehouse == "" || err != nil || n < 0 || n > math.MaxInt-total {
					return req, fmt.Errorf("店铺 %d 的 SKU %s 仓库库存无效", id, row.ItemNum)
				}
				total += n
			}
			if total != row.Stock {
				return req, fmt.Errorf("店铺 %d 的 SKU %s 库存与本店仓库合计不一致", id, row.ItemNum)
			}
			if total > math.MaxInt-merged.Stock {
				return req, fmt.Errorf("SKU %s 的合并库存超出范围", row.ItemNum)
			}
			merged.Stock += total
			merged.ShopIDToWarehouseIDAndStockMap[sid] = maps.Clone(stock)
			base.SKUMap[key] = merged
		}
	}
	req.ItemDetail = base
	return req, nil
}

// 创建接口只接收一份 itemDetail。仅对本次新建且店铺集合完全一致的详情补齐店铺差异。
// 每次读取最新 ossMd5；写入结果不明时停止，绝不重试创建或覆盖其他店铺。
func (c Client) CompleteCollectShops(ctx context.Context, detailID int64, ids []int64, items []CollectBoxItemDetail) error {
	if len(ids) < 2 || len(ids) != len(items) || detailID <= 0 {
		return ErrUnavailable
	}
	for i, item := range items {
		if ids[i] != item.ShopID || len(item.CollectBoxDetailShopList) != 1 || item.CollectBoxDetailShopList[0].ShopID != ids[i] {
			return ErrUnavailable
		}
		expected := CollectReceipt{ShopIDs: ids, ShopID: item.ShopID, DetailID: detailID, Title: item.Title, CID: item.CID, SKUCount: len(item.SKUMap), Expected: &item}
		item.BrandID = normalizedBrand(item.CollectBoxDetailShopList[0].BrandID)
		data, err := c.readCollectReceipt(ctx, expected)
		if err != nil {
			return fmt.Errorf("店铺 %d 回读失败 · %w", item.ShopID, err)
		}
		if _, err := verifyCollectItem(expected, data.Info); err == nil {
			continue
		}
		// 初建时各店可能仍是共用的首店标题。拒绝覆盖创建后由他人改写的陌生标题。
		knownTitle := data.Info.Title == item.Title || data.Info.Title == items[0].Title
		if strings.TrimSpace(data.ETag) == "" || !knownTitle || data.Info.CID != item.CID {
			return fmt.Errorf("店铺 %d 无法确认本次创建的店铺资料", item.ShopID)
		}
		item.Site, item.DetailID, item.Version = "TH", detailID, data.Info.Version
		item.CollectBoxDetailShopList = nil
		body := struct {
			Detail int64                `json:"detailId"`
			Shop   int64                `json:"shopId"`
			ETag   string               `json:"ossMd5"`
			Info   CollectBoxItemDetail `json:"shopCollectItemInfo"`
		}{detailID, item.ShopID, data.ETag, item}
		var reply struct {
			Result string `json:"result"`
			Code   string `json:"code"`
			Data   struct {
				ETag string `json:"ossMd5"`
			} `json:"data"`
		}
		if err := c.doSignedJSON(ctx, "/open/v1/product/collect_box/tiktok/collect_box/save_shop_collect_item_info", body, &reply); err != nil {
			return fmt.Errorf("店铺 %d 保存失败 · %w", item.ShopID, err)
		}
		if !writeAccepted(reply.Result, reply.Code) || reply.Data.ETag == "" {
			return fmt.Errorf("店铺 %d 资料保存结果待核实", item.ShopID)
		}
	}
	return nil
}

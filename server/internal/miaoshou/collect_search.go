package miaoshou

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
)

const collectSearchPath = "/open/v1/product/collect_box/tiktok/collect_box/search_collect_box_detail_list"

var ErrPossibleCollect = errors.New("妙手采集箱中存在相同印花编号的候选商品")

// 446814591 的货源 ID 过滤器不是印花编号。跨状态读取，在本地排除明显重复。
// 列表没有命中不等于创建失败，调用前仍须由操作人核实未创建。
func (c Client) CheckCollectConflict(ctx context.Context, code string, shops map[string]bool) error {
	if code == "" || len(shops) == 0 || c.AppKey == "" || c.AppSecret == "" {
		return ErrUnavailable
	}
	const limit = 500
	for page := 1; page <= 5; page++ {
		var response struct {
			Result, Code string
			Data         struct {
				Rows []struct {
					Title, ItemNum string
					Shops          []struct {
						ID json.Number `json:"shopId"`
					} `json:"collectBoxDetailShopList"`
				} `json:"detailList"`
			}
		}
		input := struct {
			Page   int      `json:"pageNo"`
			Size   int      `json:"pageSize"`
			Filter struct{} `json:"filter"`
		}{Page: page, Size: limit}
		if err := c.doSignedJSON(ctx, collectSearchPath, input, &response); err != nil {
			return err
		}
		if !writeAccepted(response.Result, response.Code) || response.Data.Rows == nil {
			return ErrUnavailable
		}
		for _, row := range response.Data.Rows {
			if row.Title == "" && row.ItemNum == "" {
				return ErrUnavailable
			}
			if !strings.Contains(row.Title, code) && !strings.Contains(row.ItemNum, code) {
				continue
			}
			if len(row.Shops) == 0 {
				return ErrPossibleCollect
			}
			for _, shop := range row.Shops {
				if shop.ID == "" || shops[shop.ID.String()] {
					return ErrPossibleCollect
				}
			}
		}
		if len(response.Data.Rows) < limit {
			return nil
		}
	}
	// 无法查完时不放开重复创建保护。
	return ErrUnavailable
}

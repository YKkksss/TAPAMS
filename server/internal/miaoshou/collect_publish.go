package miaoshou

import (
	"context"
	"encoding/json"
	"strconv"
	"strings"
)

const publishRecordsPath = "/open/v1/product/collect_box/tiktok/move_collect/search_move_collect_list"

// 发布记录接口无法按采集箱详情号过滤。仅匹配本店、本详情的记录，找不到时保留原状态。
func (c Client) CollectPublishStatus(ctx context.Context, shopID int64, detailID string) (string, error) {
	status, _, err := c.CollectPublishResult(ctx, shopID, detailID)
	return status, err
}

func (c Client) CollectPublishResult(ctx context.Context, shopID int64, detailID string) (string, string, error) {
	if shopID <= 0 || detailID == "" {
		return "", "", ErrUnavailable
	}
	shop := strconv.FormatInt(shopID, 10)
	for page := 1; page <= 5; page++ {
		var response struct {
			Result string
			Code   string
			Data   struct {
				Rows []struct {
					ShopID             json.Number
					CollectBoxDetailID json.Number
					Site               string
					Status             string
					Reason             string
				} `json:"moveCollectDetailList"`
			}
		}
		input := map[string]interface{}{"pageNo": page, "pageSize": 20, "filter": struct{}{}}
		if err := c.doSignedJSON(ctx, publishRecordsPath, input, &response); err != nil {
			return "", "", err
		}
		if !writeAccepted(response.Result, response.Code) || response.Data.Rows == nil {
			return "", "", ErrUnavailable
		}
		status, reason := "", ""
		for _, row := range response.Data.Rows {
			if row.ShopID.String() != shop || row.CollectBoxDetailID.String() != detailID || row.Site != "" && !strings.EqualFold(row.Site, "TH") {
				continue
			}
			if status != "" || row.Status == "" {
				return "", "", nil
			}
			status = strings.ToLower(row.Status)
			reason = cleanCollectText(row.Reason)
		}
		if status != "" || len(response.Data.Rows) < 20 {
			return status, reason, nil
		}
	}
	return "", "", nil
}

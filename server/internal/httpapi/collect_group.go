package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"strconv"

	"github.com/google/uuid"
	"tapams/server/internal/db"
	"tapams/server/internal/identity"
	m "tapams/server/internal/miaoshou"
)

type collectInput struct {
	Target  *db.DraftTarget  `json:"target,omitempty"`
	Targets []db.DraftTarget `json:"targets,omitempty"`
	Confirm bool             `json:"confirm"`
	Publish bool             `json:"publish,omitempty"`
}

// 一次确认只对应一个稿件版本。旧客户端的单店请求仍使用 target。
func (in collectInput) selected() ([]db.DraftTarget, bool) {
	rows := in.Targets
	if in.Target != nil && rows == nil {
		rows = []db.DraftTarget{*in.Target}
	} else if in.Target != nil || len(rows) < 2 {
		return nil, false
	}
	if !in.Confirm || len(rows) > 100 {
		return nil, false
	}
	seen := make(map[uuid.UUID]bool, len(rows))
	for _, row := range rows {
		if row.Draft == uuid.Nil || row.Draft != rows[0].Draft || row.Revision < 1 || row.Revision != rows[0].Revision ||
			row.Shop == uuid.Nil || seen[row.Shop] || len(row.Expected) != 64 {
			return nil, false
		}
		seen[row.Shop] = true
	}
	return rows, true
}

type collectEntry struct {
	target db.DraftTarget
	shop   db.ShopRow
	config json.RawMessage
	plan   singlePlan
	task   db.CollectBoxItem
}

func (entry collectEntry) checkShop(shops []db.ShopRow) error {
	for _, shop := range shops {
		if shop.ID == entry.shop.ID && shop.OrgID == entry.shop.OrgID && shop.Name == entry.shop.Name && shop.ExternalShopID == entry.shop.ExternalShopID &&
			shop.RowVersion == entry.shop.RowVersion && (tkQuery{site: "TH", shops: []int64{entry.plan.item.ShopID}}).allowed([]db.ShopRow{shop}) {
			return nil
		}
	}
	return identity.ErrDenied
}

// 在转存前后、提交上架前使用同一组店铺。禁止授权或外部店号被替换。
func checkCollectShops(ctx context.Context, sc *identity.Scope, entries []collectEntry, original m.Client, cache tkCache, checkRules bool) error {
	shops, err := sc.Queries().ListShops(ctx, sc.OrganizationID(), "", false)
	if err != nil {
		return err
	}
	current, err := miaoshouClient(ctx, sc)
	if err != nil || current.AppKey != original.AppKey || current.BaseURL != original.BaseURL || current.AppSecret != original.AppSecret {
		return identity.ErrDenied
	}
	rules := newListingCheck(sc.OrganizationID().String(), current, cache, shops)
	for _, entry := range entries {
		if err := entry.checkShop(shops); err != nil {
			return err
		}
		if !checkRules {
			continue
		}
		if entry.target.Delivery != nil {
			_, config, err := deliveryConfig(ctx, sc, rules, entry.target, entry.shop)
			if err != nil {
				return err
			}
			before, err1 := db.ListingContent(entry.config)
			after, err2 := db.ListingContent(config)
			if err1 != nil || err2 != nil || string(before) != string(after) {
				return identity.ErrInput
			}
		}
		if issue := rules.validatePlan(ctx, entry.shop.ExternalShopID, entry.config, entry.plan); issue != nil {
			return issue
		}
	}
	return nil
}

func groupRequest(entries []collectEntry) (m.CollectBoxCreateRequest, []m.CollectBoxItemDetail, error) {
	items := make([]m.CollectBoxItemDetail, len(entries))
	for i, e := range entries {
		item := e.plan.item
		if len(item.CollectBoxDetailShopList) != 1 {
			return m.CollectBoxCreateRequest{}, nil, identity.ErrInput
		}
		if brand := item.CollectBoxDetailShopList[0].BrandID; brand != "" {
			item.BrandID = brand
		}
		items[i] = item
	}
	req, err := m.SharedCollectRequest(items)
	return req, items, err
}

// 多店只创建一次。全部店铺设置完成后再逐店终检，不接受部分通过就上架。
func createCollectGroup(ctx context.Context, cache tkCache, org string, client m.Client, entries []collectEntry, created ...func(int64) error) (int64, bool, error) {
	if len(entries) == 1 {
		return createAndVerifyBox(ctx, cache, org, client, entries[0].plan, created...)
	}
	req, items, err := groupRequest(entries)
	if err != nil {
		return 0, false, err
	}
	id, err := client.CreateCollectBoxProduct(ctx, req)
	if err != nil || id <= 0 {
		return id, false, err
	}
	if len(created) > 0 {
		if err := created[0](id); err != nil {
			return id, false, err
		}
	}
	if err := client.CompleteCollectShops(ctx, id, req.ShopIDs, items); err != nil {
		return id, false, err
	}
	for i, item := range items {
		got, err := client.VerifyCollectReceipt(ctx, m.CollectReceipt{DetailID: id, ShopIDs: req.ShopIDs, ShopID: item.ShopID, Title: item.Title, CID: item.CID, SKUCount: len(item.SKUMap), Expected: &item})
		if !checkSaleReceipt(ctx, cache, org, client, entries[i].plan.profile, item, got, err) {
			return id, false, errors.New("店铺 " + strconv.FormatInt(item.ShopID, 10) + " 回读未通过 · " + collectDiagnostic(err))
		}
	}
	return id, true, nil
}

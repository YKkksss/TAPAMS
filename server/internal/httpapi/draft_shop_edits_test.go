package httpapi

import (
	"encoding/json"
	"testing"

	"tapams/server/internal/db"
)

func TestDraftShopDelivery(t *testing.T) {
	var d singleDraft
	err := json.Unmarshal([]byte(`{"title_th":"公用标题","description_th":"公用描述","shop_product":{"targets":["21","29:blue"]},
 "shop_edits":{"29:blue":{"title_th":"本店标题","description_th":"本店描述","weight":320,"stock":12,"warehouse":"919","overrides":{"A":{"price_thb":"95"}}},
 "38":{"weight":660}}}`), &d)
	if err != nil {
		t.Fatal(err)
	}
	for _, p := range []db.ShopProduct{{Shop: "21"}, {Shop: "29", Scheme: "blue"}, {Shop: "29"}, {Shop: "38"}} {
		p.Weight = 200
		item := d
		plan := d.shopEdit(p).Apply(p)
		applyDelivery(&item, plan)
		if p.SchemeKey() == "29:blue" {
			if item.Title != "本店标题" || item.Description != "本店描述" || item.WeightG != 320 || plan.Stock != 12 || plan.Warehouse != "919" || item.Overrides["A"].PriceTHB != "95" {
				t.Fatal("目标店独立修改未生效")
			}
		} else if item.Title != "公用标题" || item.Description != "公用描述" || item.WeightG != 200 || len(item.Overrides) != 0 {
			t.Fatal("其他店铺或方案错误继承本店调整")
		}
	}
}

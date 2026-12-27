package db

import (
	"encoding/json"
	"github.com/google/uuid"
	"testing"
	"time"
)

func TestListingCheck(t *testing.T) {
	org := uuid.New()
	shop := ShopRow{ID: uuid.New(), ExternalShopID: "9223372036854775807", RowVersion: 1}
	target := DraftTarget{Shop: shop.ID, Draft: uuid.New(), Revision: 1}
	raw := json.RawMessage(`{"miaoshou":{"cid":"12","deliveryOptionSetType":"default","collectBoxDetailShopList":[{"shopId":"9223372036854775807","site":"TH"}]},"miaoshou_metadata":{"version":2,"cid":"12","site":"TH","warehouses":{"9223372036854775807":"100"},"fetched_at":"` + time.Now().UTC().Add(-time.Minute).Format(time.RFC3339) + `"}}`)
	run := func() DraftAssessment {
		out := DraftAssessment{DraftTarget: target}
		out.checkConfiguration(org, shop, raw)
		return out
	}
	good := run()
	if len(good.Reasons) != 0 || len(good.Digest) != 64 {
		t.Fatal(good)
	}
	target.Expected = good.Digest
	if next := run(); len(next.Reasons) != 0 {
		t.Fatal(next)
	}
	target.Price = "24.20"
	if next := run(); len(next.Reasons) != 1 || next.Reasons[0] != "STALE_DIGEST" {
		t.Fatal(next)
	}
	target.Expected = ""
	shop.ExternalShopID = "1"
	if next := run(); len(next.Reasons) != 1 || next.Reasons[0] != "SHOP_CONFIG" {
		t.Fatal(next)
	}
	raw = json.RawMessage("{}")
	if next := run(); len(next.Reasons) < 2 {
		t.Fatal(next)
	}
}
func TestRevisionPictures(t *testing.T) {
	m, s, c := uuid.New(), uuid.New(), uuid.New()
	image := func(id uuid.UUID, kind, color string) DraftImage {
		return DraftImage{Slot: uuid.New(), Asset: id, Kind: kind, Color: color, Transform: json.RawMessage("{}")}
	}
	r := DraftRevision{Cover: m, SKUCovers: map[string]uuid.UUID{"white": s}, ChartCover: &c, Images: []DraftImage{image(m, "main", ""), image(s, "sku", "white"), image(c, "detail", "")}}
	if !r.validPictures() {
		t.Fatal("原稿不可用")
	}
	r.SKUCovers = map[string]uuid.UUID{"black": s}
	if r.validPictures() {
		t.Fatal("跨色误选")
	}
	r.SKUCovers = nil
	r.ChartCover = &s
	if r.validPictures() {
		t.Fatal("尺码图误选")
	}
}

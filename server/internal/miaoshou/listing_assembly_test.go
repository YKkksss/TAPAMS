package miaoshou

import (
	"strings"
	"testing"
	"time"
)

func TestOfflineAssembly(t *testing.T) {
	now := time.Now()
	image := "https://img.invalid/a"
	key := ";1;2;"
	manifest := ListingManifest{Organization: "o", Draft: "d", Digest: "hash", CID: "123", Version: "1", Mode: "shop", Shop: 11, Revision: 2, Expires: now.Add(time.Hour), Authorized: true,
		RequiredMaker: true, Makers: []string{"m"}, Warehouses: []string{"w"}, Pictures: []string{image}, SKUKeys: map[string]string{key: "DS+white+M+@1"},
		Currency: "CNY", OriginCurrency: "CNY", DisplayCurrency: "THB", PriceSource: "fixture", StockSource: "fixture", Precision: 2,
		Certificates: []string{"c"}, Files: map[string]CertificationFile{"c": {"o", "11", "123", "id", "PDF", "https://test.invalid/f", now.Add(time.Hour)}}}
	sku := CollectBoxSKU{ItemNum: manifest.SKUKeys[key], Weight: .2, Price: 17.28, PriceIncludeVAT: 88, OriginPrice: 12, Stock: 1, IsDelete: "0", ShopIDToWarehouseIDAndStockMap: map[string]map[string]string{"11": {"w": "1"}}}
	d := CollectBoxItemDetail{Title: strings.Repeat("ก", 30), Notes: "<p>ทดสอบ</p>", ImgURLs: []string{image}, Weight: .2, PackageLength: 1, PackageWidth: 2, PackageHeight: 3, CID: "123", DeliveryOptionSetType: "default", SKUMap: map[string]CollectBoxSKU{key: sku}, CollectBoxDetailShopList: []CollectBoxDetailShop{{ShopID: 11, Site: "TH", ManufacturerIDs: []string{"m"}}}}
	out, err := AssembleListing(manifest, manifest, d, now)
	if err != nil || out.ShopIDs[0] != 11 || out.ItemDetail.ShopID != 11 || len(out.ItemDetail.ProductCertifications) != 1 {
		t.Fatal(err)
	}
	other := manifest
	other.Revision++
	if _, err = AssembleListing(manifest, other, d, now); err == nil {
		t.Fatal("旧版")
	}
	for _, change := range []func(*ListingManifest){
		func(m *ListingManifest) { m.Currency = "" },
		func(m *ListingManifest) { m.Precision = 1 },
		func(m *ListingManifest) { m.Warehouses = []string{"other"} },
		func(m *ListingManifest) { m.Makers = nil },
		func(m *ListingManifest) { m.RequiredVideo = true },
		func(m *ListingManifest) { m.RequiredChart = true },
		func(m *ListingManifest) { m.Files = nil },
		func(m *ListingManifest) { m.RequiredBrand = true },
		func(m *ListingManifest) { m.Authorized = false },
		func(m *ListingManifest) { m.Expires = now },
	} {
		bad := manifest
		change(&bad)
		if _, err = AssembleListing(bad, bad, d, now); err == nil {
			t.Fatal("应阻断异常目标")
		}
	}
	sku.Stock = 0
	d.SKUMap[key] = sku
	if _, err = AssembleListing(manifest, manifest, d, now); err == nil {
		t.Fatal("库存总数错误")
	}
}

package miaoshou

import (
	"errors"
	"math"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

// 单店服务端清单只能由当前组织的授权、规则和稿件快照生成，不作为桌面端请求结构。
type ListingManifest struct {
	OmitVersion                                                                                      bool
	Organization, Draft, Digest, CID, Version, Mode                                                  string
	Shop                                                                                             int64
	Revision                                                                                         int
	Expires                                                                                          time.Time
	Authorized, RequiredBrand, RequiredMaker, RequiredPerson, RequiredChart, RequiredVideo, AllowCOD bool
	Brands, Makers, People, Warehouses, Certificates, Pictures, Videos                               []string
	Attributes                                                                                       []CollectBoxProductAttribute
	Properties                                                                                       []CollectBoxSKUProperty
	Files                                                                                            map[string]CertificationFile
	SKUKeys                                                                                          map[string]string
	Currency, OriginCurrency, DisplayCurrency, PriceSource, StockSource                              string
	Precision                                                                                        int
}

var errManifest = errors.New("目标或规则已变化，请重新预检")
var errListing = errors.New("本店资料不完整或含未经确认的数据")

func validListingAmount(v float64, precision int) bool {
	if precision < 0 || precision > 4 || v <= 0 || v >= 1e10 || math.IsNaN(v) {
		return false
	}
	n := v * math.Pow10(precision)
	return math.Abs(math.Round(n)-n) < 0.000001
}
func approvedIDs(ids, allowed []string, required bool) bool {
	if required && len(ids) == 0 {
		return false
	}
	seen := map[string]bool{}
	for _, id := range ids {
		if id == "" || seen[id] || !slices.Contains(allowed, id) {
			return false
		}
		seen[id] = true
	}
	return true
}

// 不调用创建接口。再次校验确认时的身份与最新快照；输出只含该店，不沿用旧详情编号。
func AssembleListing(confirmed, live ListingManifest, d CollectBoxItemDetail, now time.Time) (CollectBoxCreateRequest, error) {
	var empty CollectBoxCreateRequest
	if !live.Authorized || live.Organization == "" || live.Shop <= 0 || live.Draft == "" || live.Revision < 1 || live.Digest == "" || !live.Expires.After(now) || !reflect.DeepEqual(confirmed, live) {
		return empty, errManifest
	}
	if live.Mode != "shop" || len(live.Version) > 1 || live.Version == "" && !live.OmitVersion || d.DetailID != 0 || d.ShopID != 0 && d.ShopID != live.Shop || d.EditModel != "" && d.EditModel != live.Mode || d.Version != "" && d.Version != live.Version {
		return empty, errListing
	}
	d.ShopID = live.Shop
	d.EditModel = live.Mode
	d.Version = live.Version
	if d.CID != live.CID || d.CID == "" || len(d.CID) > 20 || d.DeliveryOptionSetType != "default" || len(d.CollectBoxDetailShopList) != 1 || len(d.ImgURLs) < 1 || len(d.ImgURLs) > 9 || d.Weight < 0.001 || d.Weight > 100 || d.PackageLength <= 0 || d.PackageWidth <= 0 || d.PackageHeight <= 0 || utf8.RuneCountInString(d.Title) < 25 || utf8.RuneCountInString(d.Title) > 255 || strings.TrimSpace(d.Notes) == "" || utf8.RuneCountInString(d.Notes) > 10000 {
		return empty, errListing
	}
	shop := d.CollectBoxDetailShopList[0]
	if shop.ShopID != live.Shop || shop.Site != "TH" || live.RequiredBrand && shop.BrandID == "" || shop.BrandID != "" && !slices.Contains(live.Brands, shop.BrandID) || !approvedIDs(shop.ManufacturerIDs, live.Makers, live.RequiredMaker) || !approvedIDs(shop.ResponsiblePersonIDs, live.People, live.RequiredPerson) {
		return empty, errListing
	}
	d.BrandID = shop.BrandID
	if d.IsCODOpen != "" && (!live.AllowCOD || d.IsCODOpen != "0" && d.IsCODOpen != "1") {
		return empty, errListing
	}
	if live.RequiredVideo && d.MainImgVideoURL == "" || d.MainImgVideoURL != "" && (!httpsPicture(d.MainImgVideoURL) || len(d.MainImgVideoURL) > 500 || !slices.Contains(live.Videos, d.MainImgVideoURL)) {
		return empty, errListing
	}
	if live.RequiredChart && d.SizeChart == "" || d.SizeChart != "" && (d.SizeChartType != "image" || len(d.SizeChart) > 255 || !slices.Contains(live.Pictures, d.SizeChart) || !httpsPicture(d.SizeChart)) {
		return empty, errListing
	}
	if !reflect.DeepEqual(d.ProductAttributes, live.Attributes) || !reflect.DeepEqual(d.SKUPropertyList, live.Properties) {
		return empty, errListing
	}
	for _, url := range d.ImgURLs {
		if !slices.Contains(live.Pictures, url) || !httpsPicture(url) {
			return empty, errListing
		}
	}
	for _, p := range d.SKUPropertyList {
		for _, v := range p.AttrValueList {
			if v.AttrValueID == "" || v.ImgURL != "" && (len(v.ImgURL) > 255 || !httpsPicture(v.ImgURL) || !slices.Contains(live.Pictures, v.ImgURL)) {
				return empty, errListing
			}
		}
	}
	key := strconv.FormatInt(live.Shop, 10)
	d.ProductCertifications = nil
	for _, id := range live.Certificates {
		f := live.Files[id]
		if !f.Applicable(live.Organization, key, d.CID, now) {
			return empty, errListing
		}
		d.ProductCertifications = append(d.ProductCertifications, CollectBoxCertification{ID: id, GmtExpirationDate: f.Expiration.UTC().Format(time.RFC3339), Files: []CollectBoxCertificationFile{{FileID: f.ID, FileType: f.Type, FileURL: f.URL}}})
	}
	known := func(c string) bool { return c == "CNY" || c == "THB" }
	if live.PriceSource == "" || live.StockSource == "" || !known(live.Currency) || !known(live.OriginCurrency) || live.DisplayCurrency != "THB" || len(d.SKUMap) == 0 || len(d.SKUMap) != len(live.SKUKeys) {
		return empty, errListing
	}
	seen := map[string]bool{}
	for k, row := range d.SKUMap {
		if row.ItemNum == "" || len(row.ItemNum) > 50 || seen[row.ItemNum] || live.SKUKeys[k] != row.ItemNum || row.IsDelete != "0" || row.Weight <= 0 || row.Weight > 100 || row.Stock < 0 || row.Stock > 99999999 || len(row.ShopIDToWarehouseIDAndStockMap) != 1 {
			return empty, errListing
		}
		seen[row.ItemNum] = true
		if !validListingAmount(row.Price, live.Precision) || !validListingAmount(row.OriginPrice, live.Precision) || !validListingAmount(row.PriceIncludeVAT, live.Precision) || row.PreSale != nil && row.PreSale.Type != "NONE" {
			return empty, errListing
		}
		total := 0
		wh := row.ShopIDToWarehouseIDAndStockMap[key]
		if len(wh) == 0 {
			return empty, errListing
		}
		for warehouse, s := range wh {
			n, e := strconv.Atoi(s)
			if e != nil || n < 0 || n > 99999999 || !slices.Contains(live.Warehouses, warehouse) {
				return empty, errListing
			}
			total += n
		}
		if total != row.Stock {
			return empty, errListing
		}
	}
	return CollectBoxCreateRequest{ShopIDs: []int64{live.Shop}, ItemDetail: d}, nil
}

package httpapi

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"strconv"

	"github.com/redis/go-redis/v9"
	m "tapams/server/internal/miaoshou"
)

// 参考库按组织、妙手账号、店铺、站点和款号隔离。跨类目只展示类目名。
type salesReference struct {
	Category   string              `json:"category"`
	Detail     string              `json:"detail"`
	Attributes map[string][]string `json:"attributes,omitempty"`
	Sales      shopSales           `json:"sales"`
	Ref        string              `json:"ref"`
	Status     string              `json:"status"`
}

func libraryKey(org string, client m.Client, shop int64, style string) string {
	return (tkQuery{kind: "sales-library", site: "TH", shops: []int64{shop}, name: style}).key(org, client)
}
func salesRef(p shopSales) string {
	raw, _ := json.Marshal(p)
	return fmt.Sprintf("%x", sha256.Sum256(raw))
}
func salesLibrary(ctx context.Context, cache tkCache, org string, client m.Client, shop, cid int64, style string) ([]salesReference, map[string]string, error) {
	raw, e := cache.load(ctx, libraryKey(org, client, shop, style))
	if errors.Is(e, redis.Nil) {
		return nil, nil, nil
	}
	var all []salesReference
	if e != nil || json.Unmarshal(raw, &all) != nil {
		return nil, nil, errTKStorage
	}
	var options []salesReference
	cats := map[string]string{}
	key := salesKey(org, client, shop, cid, style)
	for _, v := range all {
		p := v.Sales
		if p.Shop != strconv.FormatInt(shop, 10) || p.Style != style || len(p.Keys) == 0 || v.Ref != salesRef(p) {
			return nil, nil, errTKStorage
		}
		cats[p.CID] = v.Category
		if p.CID != strconv.FormatInt(cid, 10) {
			continue
		}
		status, err := cache.load(ctx, p.statusKey(key))
		if err != nil && !errors.Is(err, redis.Nil) {
			return nil, nil, errTKStorage
		}
		if string(status) == "invalid" {
			continue
		}
		v.Status = "matched"
		if string(status) == "verified" {
			v.Status = "verified"
		}
		options = append(options, v)
	}
	return options, cats, nil
}

func knownReference(ctx context.Context, cache tkCache, org string, client m.Client, shop, cid int64, want shopSales) bool {
	options, _, err := salesLibrary(ctx, cache, org, client, shop, cid, want.Style)
	if err != nil {
		return false
	}
	for _, v := range options {
		if reflect.DeepEqual(v.Sales, want) {
			return true
		}
	}
	return false
}

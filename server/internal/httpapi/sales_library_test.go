package httpapi

import (
	"context"
	"encoding/json"
	m "tapams/server/internal/miaoshou"
	"testing"
)

func TestSalesLibraryIsolation(t *testing.T) {
	client := m.Client{}
	cache := memoryTK{}
	ctx := context.Background()
	p, _ := readShopSales(sampleShirt(7, "a"), 7, "X1")
	key := libraryKey("org", client, 7, "X1")
	cache[key], _ = json.Marshal([]salesReference{{Sales: p, Ref: salesRef(p), Category: "短袖"}})
	options, _, e := salesLibrary(ctx, cache, "org", client, 7, 123, "X1")
	if e != nil || len(options) != 1 || options[0].Status != "matched" {
		t.Fatal(e)
	}
	if !currentShopSales(ctx, cache, "org", client, "7", "123", map[string]shopSales{"7": p}) {
		t.Fatal("未匹配")
	}
	for _, scope := range []struct {
		shop, cid int64
		style     string
	}{{8, 123, "X1"}, {7, 124, "X1"}, {7, 123, "X2"}} {
		vs, _, err := salesLibrary(ctx, cache, "org", client, scope.shop, scope.cid, scope.style)
		if err != nil || len(vs) != 0 {
			t.Fatal("跨范围读取")
		}
	}
	cache[p.statusKey(salesKey("org", client, 7, 123, "X1"))] = []byte("invalid")
	if currentShopSales(ctx, cache, "org", client, "7", "123", map[string]shopSales{"7": p}) {
		t.Fatal("失效后仍可用")
	}
}

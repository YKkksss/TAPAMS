package httpapi

import (
	"context"
	"encoding/json"
	"tapams/server/internal/miaoshou"
	"testing"
	"time"
)

type listingCache map[string][]byte

func (c listingCache) load(_ context.Context, k string) ([]byte, error) { return c[k], nil }
func (c listingCache) save(context.Context, string, []byte, time.Duration) error {
	panic("预检禁止写入")
}
func TestListingSnapshotScope(t *testing.T) {
	now := time.Now().UTC()
	client := miaoshou.Client{}
	raw, _ := json.Marshal(map[string]interface{}{"miaoshou": json.RawMessage(`{"cid":"5","productAttributes":[{"attributeId":"3","attributeValues":[{"valueId":"4","valueName":"A"}]}]}`), "miaoshou_metadata": map[string]interface{}{"warehouses": map[string]string{"1": "8"}, "shop_ids": []string{"1"}, "cid": "5", "dictionary_times": []time.Time{now, now}}})
	cache := listingCache{}
	for _, q := range []tkQuery{{kind: "warehouses", site: "TH", shops: []int64{1}}, {kind: "category-metadata", site: "TH", cid: 5, shops: []int64{1}}} {
		cache[q.key("org", client)], _ = json.Marshal(tkSnapshot{At: now, Data: json.RawMessage(`{"shopWarehouseList":[{"shopId":1,"warehouseList":[{"warehouseId":"8","warehouseEffectStatus":"1"}]}],"categoryMetadata":{"categoryProductAttrList":[{"attrId":"3","values":[{"id":"4","name":"A"}]}]}}`)})
	}
	test := func(org, shop string) bool {
		return currentListingRules(context.Background(), cache, client, org, shop, raw, map[string]tkSnapshot{})
	}
	if !test("org", "1") || test("other", "1") || test("org", "2") {
		t.Fatal("字典未按店铺与组织隔离")
	}
	for k := range cache {
		delete(cache, k)
		break
	}
	if test("org", "1") {
		t.Fatal("缺失规则不能通过")
	}
}

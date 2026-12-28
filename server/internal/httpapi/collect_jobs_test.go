package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"tapams/server/internal/db"
	m "tapams/server/internal/miaoshou"
)

func TestCollectJobIsolation(t *testing.T) {
	a := db.DraftTarget{Draft: uuid.New(), Shop: uuid.New(), Revision: 1, Expected: strings.Repeat("a", 64)}
	b, c := a, a
	b.Shop = uuid.New()
	c.Draft = uuid.New()
	in := collectSubmission{Groups: [][]db.DraftTarget{{a, b}, {c}}, Confirm: true}
	if !in.valid() || in.Publish {
		t.Fatal("默认仅入箱")
	}
	in.Groups[1][0] = a
	if in.valid() {
		t.Fatal("同稿不能重复排队")
	}
	payload, _ := json.Marshal(db.CollectReservation{DraftTarget: a, Job: uuid.New(), Actor: uuid.New(), Size: 2})
	row := collectBoxItemMap(db.CollectBoxItem{State: "submitting", RequestSnapshot: payload, ResponseSnapshot: json.RawMessage(`{"image_done":1,"image_total":2,"phase":"uploading","reuse":{"url":"private-image"}}`)})
	raw, _ := json.Marshal(row)
	if row["image_done"] != 1 || row["phase"] != "uploading" || row["job_id"] == "" || strings.Contains(string(raw), "private-image") {
		t.Fatal("进度或私密信息隔离错误")
	}
	for _, test := range []struct {
		id       int64
		verified bool
		err      error
		want     string
	}{
		{0, false, context.DeadlineExceeded, "uncertain"}, {0, false, m.ErrRequestRejected, "failed"}, {88, false, errors.New("回读失败"), "created"}, {88, true, nil, "created"},
	} {
		if state, _ := collectOutcome(test.id, test.verified, test.err); state != test.want {
			t.Fatal(state)
		}
	}
}

func TestCollectJobCheckpoint(t *testing.T) {
	x, y := uuid.New(), uuid.New()
	entries := []collectEntry{{plan: singlePlan{main: []uuid.UUID{x, y}}}}
	c := m.Client{}
	saved := newPictureCheckpoint(c, entries, nil)
	count := 0
	upload := func(context.Context, string) (m.PictureReceipt, error) {
		count++
		if count == 2 {
			return m.PictureReceipt{}, context.DeadlineExceeded
		}
		return m.PictureReceipt{ID: int64(count), Path: "https://example.org/p.jpg", Width: 800, Height: 800}, nil
	}
	sources := map[uuid.UUID]string{x: "a", y: "b"}
	if _, ids, err := transferCollectPictures(t.Context(), sources, 0, upload, saved, nil); err == nil || len(ids) != 1 {
		t.Fatal("失败后应记录已转存图片")
	}
	raw, _ := json.Marshal(saved)
	j := &collectJobRun{work: db.CollectWork{Saved: raw}}
	next := newPictureCheckpoint(c, entries, j)
	if _, ids, err := transferCollectPictures(t.Context(), sources, 0, upload, next, nil); err != nil || count != 3 || len(ids) != 2 || next.Reused != 1 {
		t.Fatal("只能补传缺图")
	}
	entries[0].target.Revision++
	if newPictureCheckpoint(c, entries, j).Reused != 0 {
		t.Fatal("不可跨修订复用")
	}
	entries[0].target.Revision--
	saved.Expires = time.Now().Add(-time.Hour)
	j.work.Saved, _ = json.Marshal(saved)
	if newPictureCheckpoint(c, entries, j).Reused != 0 {
		t.Fatal("不可复用过期凭据")
	}
}

func TestCollectJobThreeShops(t *testing.T) {
	ids := []int64{21, 29, 32}
	entries := []collectEntry{}
	for _, id := range ids {
		e := groupFixture(id, 88)
		sku := e.plan.item.SKUMap[";"+strconv.FormatInt(id, 10)+";3;"]
		e.plan.item.SKUMap = map[string]m.CollectBoxSKU{}
		for k := 0; k < 70; k++ {
			sku.ItemNum = "SKU-" + strconv.Itoa(k)
			e.plan.item.SKUMap[";"+strconv.FormatInt(id, 10)+";"+strconv.Itoa(k+1)+";"] = sku
		}
		entries = append(entries, e)
	}
	creates, reads, observed := 0, 0, false
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasSuffix(r.URL.Path, "/create_collect_box_item"):
			creates++
			var req m.CollectBoxCreateRequest
			if json.NewDecoder(r.Body).Decode(&req) != nil || !slices.Equal(req.ShopIDs, ids) || len(req.ItemDetail.SKUMap) != 70 {
				t.Error("三店合并范围错误")
			}
			for _, sku := range req.ItemDetail.SKUMap {
				if len(sku.ShopIDToWarehouseIDAndStockMap) != 3 {
					t.Error("未合并各店仓库")
					break
				}
			}
			w.Write([]byte(`{"result":"success","data":{"detailId":77}}`))
		case strings.HasSuffix(r.URL.Path, "/get_shop_collect_item_info"):
			reads++
			var q struct{ ShopID int64 }
			_ = json.NewDecoder(r.Body).Decode(&q)
			i := slices.Index(ids, q.ShopID)
			if i < 0 {
				t.Error("范围外查询")
				return
			}
			item := entries[i].plan.item
			item.DetailID = 77
			json.NewEncoder(w).Encode(map[string]interface{}{"result": "success", "data": map[string]interface{}{"claimToShopIds": ids, "ossMd5": "version", "shopCollectItemInfo": item}})
		default:
			t.Error("不应调用上架或重发")
			w.WriteHeader(400)
		}
	}))
	defer srv.Close()
	id, ok, err := createCollectGroup(t.Context(), nil, "org", m.Client{AppKey: "test", AppSecret: "test", BaseURL: srv.URL, HTTP: srv.Client()}, entries, func(id int64) error { observed = id == 77; return nil })
	if err != nil || id != 77 || !ok || !observed || creates != 1 || reads != 6 {
		t.Fatalf("创建 %d 回读 %d 核实 %v %v", creates, reads, ok, err)
	}
}

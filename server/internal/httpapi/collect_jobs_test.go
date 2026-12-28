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
	"tapams/server/internal/identity"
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
		sid := strconv.FormatInt(id, 10)
		sku := e.plan.item.SKUMap[";"+sid+";3;"]
		e.plan.item.SKUMap = map[string]m.CollectBoxSKU{}
		for k := 0; k < 70; k++ {
			sku.ItemNum = "SKU-" + strconv.Itoa(k)
			sku.Stock = int(id) + k
			sku.ShopIDToWarehouseIDAndStockMap = map[string]map[string]string{sid: {"W" + sid: strconv.Itoa(sku.Stock)}}
			e.plan.item.SKUMap[";"+sid+";"+strconv.Itoa(k+1)+";"] = sku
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
			d := req.ItemDetail
			if d.EditModel != "site" || d.ShopID != 0 || d.Site != "TH" || len(d.CollectBoxDetailShopList) != len(ids) {
				t.Error("多店共用站点资料，不能发送缺少店号的店铺模式")
				return
			}
			for i, shop := range d.CollectBoxDetailShopList {
				if shop.ShopID != ids[i] || shop.Site != "TH" || entries[i].plan.item.EditModel != "shop" {
					t.Error("创建与逐店核验的模式或店铺范围不正确")
				}
			}
			for k := 0; k < 70; k++ {
				sku := d.SKUMap[";21;"+strconv.Itoa(k+1)+";"]
				if len(sku.ShopIDToWarehouseIDAndStockMap) != 3 || sku.Stock != 21+29+32+3*k {
					t.Errorf("第 %d 个 SKU 的站点库存 %d 未按三店仓库累加", k+1, sku.Stock)
					return
				}
				for i, id := range ids {
					sid := strconv.FormatInt(id, 10)
					original := entries[i].plan.item.SKUMap[";"+sid+";"+strconv.Itoa(k+1)+";"]
					if original.Stock != int(id)+k || sku.ShopIDToWarehouseIDAndStockMap[sid]["W"+sid] != strconv.Itoa(original.Stock) {
						t.Errorf("第 %d 个 SKU 的店铺 %d 库存被改写", k+1, id)
						return
					}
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

func TestConfirmCollectScope(t *testing.T) {
	actor := identity.Account{Role: "operator", Member: uuid.New()}
	shops := []uuid.UUID{uuid.New(), uuid.New(), uuid.New()}
	req := collectAbsence{Draft: uuid.New(), Code: "110001", Confirmed: true, Versions: map[uuid.UUID]int64{}}
	receipt, _ := json.Marshal(map[string][]uuid.UUID{"shop_ids": shops})
	items := []db.CollectBoxItem{}
	now := time.Now()
	for _, shop := range shops {
		row := db.CollectBoxItem{ID: uuid.New(), Actor: actor.Member, State: "uncertain", DraftID: req.Draft, ShopID: shop, PrintCode: req.Code, CreatedAt: now, RowVersion: 2, RequestSnapshot: json.RawMessage(`{}`), ResponseSnapshot: receipt, LastError: "创建结果待核实，禁止重复提交"}
		req.Versions[row.ID] = 2
		items = append(items, row)
	}
	if group, e := req.group(items, actor); e != nil || len(group) != 3 {
		t.Fatal("历史三店回执应能整组核实", e)
	}
	for _, edit := range []func(*db.CollectBoxItem){
		func(r *db.CollectBoxItem) { r.DetailID = "21" },
		func(r *db.CollectBoxItem) { r.State = "created" },
		func(r *db.CollectBoxItem) { r.Actor = uuid.New() },
		func(r *db.CollectBoxItem) { r.RowVersion++ },
		func(r *db.CollectBoxItem) { r.CreatedAt = now.Add(time.Second) },
		func(r *db.CollectBoxItem) { r.ResponseSnapshot = json.RawMessage(`{"detail_hint":true}`) },
	} {
		copy := slices.Clone(items)
		edit(&copy[1])
		if _, err := req.group(copy, actor); err == nil {
			t.Fatal("不可释放其他人、过期、疑似成功或不完整的请求")
		}
	}
	job, _ := json.Marshal(db.CollectReservation{Job: uuid.New(), Size: 3})
	progress, _ := json.Marshal(struct {
		Phase string      `json:"phase"`
		Shops []uuid.UUID `json:"shop_ids"`
	}{"creating", shops})
	for i := range items {
		items[i].RequestSnapshot = job
		items[i].ResponseSnapshot = progress
		items[i].LastError = "上游超时"
	}
	if _, e := req.group(items, actor); e != nil {
		t.Fatal("新任务应支持按任务号整组核实", e)
	}
	delete(req.Versions, items[1].ID)
	if _, err := req.group(items, actor); err == nil {
		t.Fatal("不可只解除一部分店铺")
	}
}

package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"tapams/server/internal/db"
	m "tapams/server/internal/miaoshou"
)

func TestSharedCollectReceipts(t *testing.T) {
	entries := []collectEntry{groupFixture(21, 88), groupFixture(29, 92)}
	for i := range entries {
		entries[i].task.ID = uuid.New()
	}
	reply := gin.H{"id": entries[0].task.ID, "state": "created", "detail_id": "77", "verified": true}
	finishCollectRequest(reply, true, entries, 77, func(raw []json.RawMessage) error {
		if len(raw) != len(entries) {
			t.Fatal("缺少店铺回执")
		}
		for i, shop := range []string{"21", "29"} {
			var receipt struct {
				ID     uuid.UUID
				Shop   string `json:"publish_shop_id"`
				Detail string `json:"detail_id"`
			}
			if json.Unmarshal(raw[i], &receipt) != nil || receipt.ID != entries[i].task.ID || receipt.Shop != shop || receipt.Detail != "77" {
				t.Fatal("回执必须按店分开且共用一个详情编号")
			}
		}
		return nil
	}, func() publishOutcome { return publishOutcome{Status: "accepted"} }, func(publishOutcome) error { return nil })
	if reply["id"] != entries[0].task.ID || reply["publish_shop_id"] != nil || reply["publish_status"] != "accepted" {
		t.Fatal("多店创建响应应只返回首条回执编号")
	}
}

func TestOptionalCollectPublish(t *testing.T) {
	for _, tc := range []struct {
		name                                          string
		publish, verified, saveFailure, updateFailure bool
		response, want                                string
		calls                                         int
	}{
		{"默认仅入箱", false, true, false, false, "", "", 0},
		{"回读失败不发布", true, false, false, false, "", "skipped", 0},
		{"回执未保存不发布", true, true, true, false, "", "unknown", 0},
		{"受理并非已发布", true, true, false, false, `{"result":"success","code":"0"}`, "accepted", 1},
		{"上架失败不影响已入箱", true, true, false, false, `{"result":"error","code":"SHOP_NOT_READY"}`, "failed", 1},
		{"上架回执不完整不重发", true, true, false, false, `{}`, "unknown", 1},
		{"第二次保存异常不重发", true, true, false, true, `{"result":"success"}`, "unknown", 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			calls := 0
			saved := false
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				var request m.CollectBoxPublishRequest
				if r.URL.Path != "/open/v1/product/collect_box/tiktok/collect_box/save_move_collect_task" || json.NewDecoder(r.Body).Decode(&request) != nil || len(request.ShopIDs) != 1 || request.ShopIDs[0] != 73 || len(request.DetailIDs) != 1 || request.DetailIDs[0] != 86 {
					t.Error("未精确限定本店、本详情")
				}
				w.Write([]byte(tc.response))
			}))
			defer srv.Close()
			client := m.Client{HTTP: srv.Client(), BaseURL: srv.URL, AppKey: "test", AppSecret: "test"}
			reply := gin.H{"state": "created", "detail_id": "86", "verified": tc.verified, "message": "已入箱", "published": false, "picture_ids": []string{"1"}}
			finishCollectRequest(reply, tc.publish, []collectEntry{groupFixture(73, 88)}, 86, func(raw []json.RawMessage) error {
				if tc.saveFailure {
					return errors.New("保存失败")
				}
				item := collectBoxItemMap(db.CollectBoxItem{State: "created", ResponseSnapshot: raw[0]})
				if item["verified"] != tc.verified || tc.publish && tc.verified && item["publish_status"] != "submitting" {
					t.Fatal("未先保存入箱状态", item)
				}
				saved = true
				return nil
			}, func() publishOutcome {
				if !saved {
					t.Fatal("回执保存前请求了上架")
				}
				calls++
				return sendCollectPublish(context.Background(), client, []int64{73}, 86)
			}, func(p publishOutcome) error {
				if tc.updateFailure {
					return errors.New("状态保存失败")
				}
				if p.Status != tc.want || p.Published {
					t.Fatal(p)
				}
				return nil
			})
			if calls != tc.calls || reply["state"] != "created" || reply["published"] != false || reply["picture_ids"] != nil || reply["publish_shop_id"] != nil || tc.publish && reply["publish_status"] != tc.want || !tc.publish && reply["publish_status"] != nil {
				t.Fatal(calls, reply)
			}
		})
	}
}

func TestPublishOutcomeRequiresSuccess(t *testing.T) {
	for _, state := range []string{"", "processing", "cancel", "fail", "success", "unexpected"} {
		r := resolvePublishStatus(state)
		if r.Published != (state == "success") || (r.Error != "") != (state == "fail" || state == "cancel") {
			t.Fatal(state, r)
		}
	}
}

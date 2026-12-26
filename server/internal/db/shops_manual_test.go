package db

import (
	"testing"
	"time"

	"github.com/google/uuid"
)

func TestShopFromRowSeparatesLocalPublishFlagFromRemoteAuth(t *testing.T) {
	lastSynced := time.Now()
	base := ShopRow{
		ID:             uuid.New(),
		Platform:       "tiktok",
		Site:           "TH",
		ExternalShopID: "1001",
		Name:           "测试店铺",
		AuthState:      "active",
		PublishEnabled: true,
		LastSyncedAt:   &lastSynced,
	}
	if value := ShopFromRow(base); value["enabled"] != true || value["publish_enabled"] != true {
		t.Fatalf("启用店铺状态错误: %#v", value)
	}

	base.PublishEnabled = false
	value := ShopFromRow(base)
	if value["enabled"] != false || value["publish_enabled"] != false || value["auth_state"] != "active" {
		t.Fatalf("本地禁用不应篡改妙手授权状态: %#v", value)
	}

	base.PublishEnabled = true
	base.AuthState = "expired"
	value = ShopFromRow(base)
	if value["enabled"] != false || value["publish_enabled"] != true {
		t.Fatalf("授权过期不应变成本地禁用: %#v", value)
	}
}

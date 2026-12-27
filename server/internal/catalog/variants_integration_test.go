package catalog

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"strconv"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"tapams/server/internal/db"
	"tapams/server/internal/identity"
)

// 只在独立空测试库执行，事务回滚，不依赖任何真实商品。
func TestStyleRepeatedSave(t *testing.T) {
	if os.Getenv("TAPAMS_CATALOG_TEST") != "1" {
		t.Skip("需要隔离的 tapams_catalog_test 数据库")
	}
	ctx := context.Background()
	conn, err := pgx.Connect(ctx, "host=/var/run/postgresql user=postgres dbname=tapams_catalog_test")
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close(ctx)
	tx, err := conn.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	sql, err := os.ReadFile("../../db/migrations/00008_products.sql")
	if err != nil {
		t.Fatal(err)
	}
	schema, _, ok := strings.Cut(string(sql), "CREATE TABLE app.template_sets")
	if !ok {
		t.Fatal("未定位到商品表定义")
	}
	_, err = tx.Exec(ctx, `CREATE SCHEMA app;
		CREATE TABLE app.organizations(id uuid PRIMARY KEY);
		CREATE TABLE app.audit_events(id uuid,org_id uuid,actor_id uuid,device_id uuid,
			request_id text,action text,entity_type text,entity_id uuid,changes jsonb,occurred_at timestamptz);`+schema)
	if err != nil {
		t.Fatal(err)
	}
	org := uuid.New()
	if _, err = tx.Exec(ctx, "INSERT INTO app.organizations VALUES($1)", org); err != nil {
		t.Fatal(err)
	}
	scope := identity.NewBackgroundScope(db.New(tx), org, uuid.New())
	svc := New()
	in := StyleWrite{StyleCode: "DS01", Name: "短袖", Platform: "TikTok", Site: "TH", CategoryID: "1", Price: "88", Currency: "THB", WeightG: 180, SchemaVersion: "catalog-v1"}
	for c := 0; c < 10; c++ {
		for n := 100; n <= 160; n += 10 {
			color, size := "color"+strconv.Itoa(c), strconv.Itoa(n)
			in.Variants = append(in.Variants, VariantInput{ColorCode: color, ColorLabel: color, SizeCode: size, SizeLabel: size})
		}
	}
	materials := make([]map[string]string, 51)
	for i := range materials {
		materials[i] = map[string]string{"asset_id": uuid.NewString()}
	}
	in.Attributes, err = json.Marshal(map[string]any{"product_materials": materials})
	if err != nil {
		t.Fatal(err)
	}
	first, err := svc.CreateStyle(ctx, scope, in)
	if err != nil {
		t.Fatal(err)
	}
	save := func(previous Style) Style {
		t.Helper()
		in.ExpectedVersion = previous.VersionID
		got, err := svc.UpdateStyle(ctx, scope, first.ID, in)
		if err != nil {
			t.Fatal(err)
		}
		if got.VersionNo != previous.VersionNo+1 || len(got.Variants) != len(in.Variants) {
			t.Fatal("版本或规格数异常")
		}
		return got
	}
	description := strings.Repeat("เสื้อยืด", 850)
	attrs := map[string]any{"product_detail": map[string]string{"description": description}}
	in.Attributes, err = json.Marshal(attrs)
	if err != nil {
		t.Fatal(err)
	}
	detail := save(first)
	if _, err = svc.UpdateStyle(ctx, scope, first.ID, in); !errors.Is(err, ErrConflict) {
		t.Fatal("旧版本未被阻止", err)
	}
	attrs["size_chart"] = map[string]string{"asset_id": materials[0]["asset_id"]}
	in.Attributes, err = json.Marshal(attrs)
	if err != nil {
		t.Fatal(err)
	}
	chart := save(detail)
	read, err := svc.GetStyle(ctx, scope, first.ID)
	if err != nil {
		t.Fatal(err)
	}
	var stored struct {
		Detail    struct{ Description string } `json:"product_detail"`
		Chart     map[string]string            `json:"size_chart"`
		Materials []map[string]string          `json:"product_materials"`
	}
	if err = json.Unmarshal(read.Attributes, &stored); err != nil || stored.Detail.Description != description ||
		stored.Chart["asset_id"] != materials[0]["asset_id"] || len(stored.Materials) != 51 {
		t.Fatal("未完整保留详情、尺码或素材", err)
	}
	for i, row := range first.Variants {
		if row != read.Variants[i] {
			t.Fatal("未修改的规格发生变化", i)
		}
	}
	original := in.Variants[0]
	in.Variants[0].ColorCode = "newcolor"
	changed := save(chart)
	in.Variants[0] = original
	in.Variants[0].ColorLabel = "新名称"
	restored := save(changed)
	if restored.Variants[0].ID != first.Variants[0].ID || restored.Variants[0].ColorLabel != "新名称" {
		t.Fatal("应复用原规格 ID 并更新名称")
	}
	in.Variants = append(in.Variants, original)
	if _, err = svc.UpdateStyle(ctx, scope, first.ID, in); !errors.Is(err, ErrInvalid) {
		t.Fatal("未拒绝重复规格", err)
	}
}

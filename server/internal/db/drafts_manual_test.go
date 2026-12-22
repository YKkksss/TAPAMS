package db

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// 只使用显式指定的隔离库；测试数据始终回滚。
func TestPublicationDraft(t *testing.T) {
	url := os.Getenv("TAPAMS_DRAFT_TEST_DB")
	if url == "" {
		t.Skip("需指定隔离数据库")
	}
	ctx := context.Background()
	conn, err := pgx.Connect(ctx, url)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close(ctx)
	tx, err := conn.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	id := uuid.New()
	seed := `
 INSERT INTO app.organizations(id,code,name,timezone,state) VALUES($1,$1::uuid::text,'测试','Asia/Shanghai','active');
 INSERT INTO app.users(id,auth_subject,display_name,state) VALUES($1,$1::uuid::text,'测试','active');
 INSERT INTO app.members(id,org_id,user_id,role,state) VALUES($1,$1,$1,'admin','active');
 INSERT INTO app.batches(id,org_id,kind,request_key,request_hash,created_by,selection,state) VALUES($1,$1,'upload','sample','test',$1,'{}','created');
 INSERT INTO app.source_items(id,org_id,channel,source_key,batch_id,route,captured_at,metadata) VALUES($1,$1,'upload','sample',$1,'direct',now(),'{}');
 INSERT INTO app.designs(id,org_id,source_id,origin) VALUES($1,$1,$1,'uploaded');
 INSERT INTO app.design_versions(id,org_id,design_id,version_no,face_mode,state) VALUES($1,$1,$1,1,'front','approved');
 INSERT INTO app.reviews(id,org_id,design_version_id,reviewer_id,decision,evidence_snapshot,request_key) VALUES($1,$1,$1,$1,'approve','{}','test');
 INSERT INTO app.print_codes(id,org_id,code,design_version_id,review_id,issued_at) VALUES($1,$1,'123',$1,$1,now());
 INSERT INTO app.styles(id,org_id,style_code,name) VALUES($1,$1,'DS01','测试');
 INSERT INTO app.style_versions(id,org_id,style_id,version_no,platform,site,category_id,price,currency,weight_g,logistics,attributes,schema_version) VALUES($1,$1,$1,1,'test','th','1',1,'THB',1,'{}','{}','1');
 INSERT INTO app.variants(id,org_id,style_id,color_code,color_label,size_code,size_label,garment_code) VALUES($1,$1,$1,'black','黑','100','100','DS01+black+100');
 INSERT INTO app.template_sets(id,org_id,style_id,set_key,name) VALUES($1,$1,$1,'test','test');
 INSERT INTO app.template_versions(id,org_id,set_id,version_no,layout_schema) VALUES($1,$1,$1,1,1);
 INSERT INTO app.assets(id,org_id,kind,bucket,object_key,sha256,mime_type,size_bytes,width_px,height_px,has_alpha,state,verified_at) VALUES($1,$1,'template','test','base',decode(repeat('a',64),'hex'),'image/png',100,1000,1000,false,'ready',now());
 INSERT INTO app.template_slots(id,org_id,template_version_id,slot_key,kind,color_code,sort_no,base_asset_id,regions) VALUES($1,$1,$1,'a','sku','black',0,$1,'{}')`
	for _, stmt := range strings.Split(seed, ";") {
		if _, err = tx.Exec(ctx, stmt, id); err != nil {
			t.Fatal(stmt, err)
		}
	}
	if _, err = tx.Exec(ctx, "SET LOCAL ROLE tapams_api"); err != nil {
		t.Fatal(err)
	}
	q := New(tx)
	if err = q.BindOrganization(ctx, id.String()); err != nil {
		t.Fatal(err)
	}
	d := Draft{ID: uuid.New(), Style: id, Template: id, Design: id, Code: "123", Title: "เสื้อ", Description: "สินค้า", Colors: []string{"black"}}
	for _, kind := range []string{"main", "sku", "detail"} {
		asset := uuid.New()
		_, err = tx.Exec(ctx, `INSERT INTO app.assets(id,org_id,kind,bucket,object_key,sha256,mime_type,size_bytes,width_px,height_px,has_alpha,state,verified_at) VALUES($1,$2,$3,'test',$3,decode(repeat('b',64),'hex'),'image/jpeg',100,1000,1000,false,'ready',now())`, asset, id, kind)
		if err != nil {
			t.Fatal(err)
		}
		if err = q.RecordImageDensity(ctx, id, asset, 96, 96); err != nil {
			t.Fatal(err)
		}
		d.Images = append(d.Images, DraftImage{Slot: id, Asset: asset, Kind: kind, Color: "black", Transform: json.RawMessage(`{"side":"front","x":0.5,"y":0.5,"width":0.3,"height":0.3}`)})
	}
	for i := 0; i < 3; i++ {
		if i == 2 {
			d.ID = uuid.New()
		}
		if err = q.SaveDraft(ctx, id, id, d); err != nil {
			t.Fatal(err)
		}
	}
	d.Title = "冲突"
	if err = q.SaveDraft(ctx, id, id, d); !errors.Is(err, pgx.ErrNoRows) {
		t.Fatal("不允许覆盖", err)
	}
	list, err := q.Drafts(ctx, id)
	if err != nil || len(list) != 2 || !strings.Contains(string(list[0]), "DS01+black+100+@123") {
		t.Fatal("稿件或 SKU 不匹配", err)
	}
}

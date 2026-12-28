package db

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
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
 INSERT INTO app.variants(id,org_id,style_id,color_code,color_label,size_code,size_label,garment_code) VALUES(gen_random_uuid(),$1,$1,'black','黑','110','110','DS01+black+110');
 UPDATE app.style_versions SET attributes=jsonb_build_object('excluded_variants',jsonb_build_array('black+110'),'template_prices',jsonb_build_object($1::uuid::text,jsonb_build_object('mode','delta','amount','10.5'))) WHERE id=$1;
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
	org := pgtype.UUID{Bytes: id, Valid: true}
	for _, title := range []string{"组织标题规则", ""} {
		settings, e := q.UpsertCreativePromptSettings(ctx, org, "提取", "裂变", title)
		if e != nil || settings.TitlePrompt != "组织标题规则" {
			t.Fatal("组织提示词兼容旧客户端", e)
		}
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
			d.Title = ""
		}
		if err = q.SaveDraft(ctx, id, id, d); err != nil {
			t.Fatal(err)
		}
	}
	pending, err := q.PreflightDraft(ctx, id, DraftTarget{Draft: d.ID, Shop: id, Revision: 1})
	if err != nil || !strings.Contains(strings.Join(pending.Reasons, ","), "TITLE_INVALID") {
		t.Fatal("待补标题应可保存，但不能投店", err, pending)
	}
	d.Title = "冲突"
	if err = q.SaveDraft(ctx, id, id, d); !errors.Is(err, pgx.ErrNoRows) {
		t.Fatal("不允许覆盖", err)
	}
	list, err := q.Drafts(ctx, id)
	if err != nil || len(list) != 2 || strings.Contains(string(list[0]), "DS01+black+110+@123") || !strings.Contains(string(list[0]), "11.5") || !strings.Contains(string(list[0]), "DS01+black+100+@123") {
		t.Fatal("稿件或 SKU 不匹配", err)
	}
	zero := 0
	edit := DraftRevision{ID: d.ID, Previous: 1, Request: uuid.New(), Title: "เสื้อใหม่ เสื้อแขนสั้นลายพิมพ์สำหรับเด็ก", Description: strings.Repeat("ก", 9000), Weight: 200, Cover: d.Images[0].Asset,
		Settings:  &DraftSettings{Category: "3456", Package: map[string]float64{"packageLength": 30}},
		Overrides: map[string]DraftOverride{"DS01+black+100+@123": {Price: "19.99", Stock: &zero}}}
	for i := 0; i < 2; i++ {
		if err = q.SaveRevision(ctx, id, id, edit); err != nil {
			t.Fatal("修订与重试", err)
		}
	}

	for _, v := range []int{1, 2} {
		page, e := q.DraftPage(ctx, id, d.ID, v, 1, 0)
		if e != nil || len(page) != 1 || strings.Contains(string(page[0]), `"category_id": "3456"`) != (v == 2) {
			t.Fatal("独立修订配置与历史", v, e)
		}
	}
	check, err := q.PreflightDraft(ctx, id, DraftTarget{Draft: d.ID, Shop: id, Revision: 2})
	if err != nil || len(check.Reasons) > 0 {
		t.Fatal("核对现行稿件", err, check)
	}
	check, err = q.PreflightDraft(ctx, id, DraftTarget{Draft: d.ID, Shop: id, Revision: 1})
	if err != nil || len(check.Reasons) != 1 || check.Reasons[0] != "STALE_REVISION" {
		t.Fatal("拒绝过期修订", err, check)
	}
	edit.Request = uuid.New()
	if err = q.SaveRevision(ctx, id, id, edit); !errors.Is(err, pgx.ErrNoRows) {
		t.Fatal("旧版应冲突", err)
	}
	list, err = q.Drafts(ctx, id)
	if err != nil || len(list) != 2 || strings.Count(string(list[0])+string(list[1]), "เสื้อใหม่") != 1 {
		t.Fatal("修订污染其他稿件", err)
	}
	edit.Previous = 2
	edit.Images = append([]DraftImage(nil), d.Images...)
	edit.Cover = d.Images[1].Asset
	edit.Layout = &PictureLayout{Main: []uuid.UUID{edit.Cover}, Detail: []uuid.UUID{edit.Cover, d.Images[0].Asset}}
	edit.SKUCovers = map[string]uuid.UUID{"black": d.Images[0].Asset}
	foreign := uuid.New()
	if _, err = tx.Exec(ctx, `INSERT INTO app.assets(id,org_id,kind,bucket,object_key,sha256,mime_type,size_bytes,width_px,height_px,has_alpha,state,verified_at,dpi_x,dpi_y)
 VALUES($1,$2,'sku','test','foreign',decode(repeat('c',64),'hex'),'image/jpeg',100,1000,1000,false,'ready',now(),96,96)`, foreign, id); err != nil {
		t.Fatal(err)
	}
	edit.Images[1].Asset, edit.Cover, edit.Layout.Main[0], edit.Layout.Detail[0] = foreign, foreign, foreign, foreign
	if err = q.SaveRevision(ctx, id, id, edit); !errors.Is(err, pgx.ErrNoRows) {
		t.Fatal("伪造本稿图位引用组织内无关成品应被拒绝", err)
	}
	edit.Images[1].Asset, edit.Cover, edit.Layout.Main[0], edit.Layout.Detail[0] = d.Images[1].Asset, d.Images[1].Asset, d.Images[1].Asset, d.Images[1].Asset
	if err = q.SaveRevision(ctx, id, id, edit); err != nil {
		t.Fatal("本稿跨用途选图", err)
	}
	list, err = q.Drafts(ctx, id)
	if err != nil || len(list) != 2 || strings.Count(string(list[0])+string(list[1]), "picture_layout") != 1 {
		t.Fatal("图片布局只属于当前稿件", err)
	}
	edit.Previous, edit.Request, edit.SKUCovers = 3, uuid.New(), nil
	if err = q.SaveRevision(ctx, id, id, edit); err != nil {
		t.Fatal("暂存空选色图", err)
	}
	check, err = q.PreflightDraft(ctx, id, DraftTarget{Draft: d.ID, Shop: id, Revision: 4})
	if err != nil || len(check.Reasons) != 1 || check.Reasons[0] != "MISSING_SKU_IMAGE" {
		t.Fatal("空选色图禁止发布", err, check)
	}
	// 上传的重贴成品只对绑定的稿号、图位生效。
	edit.Previous, edit.Request = 4, uuid.New()
	edit.Images[1].Asset, edit.Cover, edit.Layout.Main[0], edit.Layout.Detail[0] = foreign, foreign, foreign, foreign
	edit.Images[1].Transform = json.RawMessage(`{"placements":[{"side":"front"}]}`)
	edit.SKUCovers = map[string]uuid.UUID{"black": foreign}
	for _, key := range []string{"rerender-" + uuid.NewString() + "-1-", "rerender-" + d.ID.String() + "-0-", "rerender-" + d.ID.String() + "-1-"} {
		if _, err = tx.Exec(ctx, `INSERT INTO app.asset_requests(id,org_id,operation,request_key,request_hash,asset_id)
 VALUES(gen_random_uuid(),$1,'asset.upload',$2,decode(repeat('d',64),'hex'),$3)`, id, key+uuid.NewString(), foreign); err != nil {
			t.Fatal(err)
		}
		err = q.SaveRevision(ctx, id, id, edit)
		if key == "rerender-"+d.ID.String()+"-1-" {
			if err != nil {
				t.Fatal("本稿单图重贴被拒绝", err)
			}
		} else if !errors.Is(err, pgx.ErrNoRows) {
			t.Fatal("稿号或图位不同的重贴图应被拒绝", err)
		}
	}
	hasPublications, err := q.RetireDraft(ctx, id, d.ID)
	if err != nil || hasPublications {
		t.Fatal("无发布记录的稿件应可本地移除", err, hasPublications)
	}
	list, err = q.Drafts(ctx, id)
	if err != nil || len(list) != 1 {
		t.Fatal("已移除稿件不应继续出现在列表", err, len(list))
	}
	// 两套不同的店铺配置只生成一条商品记录，跨店仍需服务端核实的独立配置。
	a := ShopProduct{Shop: "11", Warehouse: "111", Brand: "0", Name: "示例", Template: id, CID: "123", Description: "ข้อมูล", Colors: []string{"black"}, Sizes: []string{"100"}, Price: "18", Cost: "12", Weight: 300, Length: 30, Width: 20, Height: 1}
	b := a
	b.Shop, b.Warehouse = "12", "112"
	plan := a
	plan.Shop, plan.Brand, plan.Warehouse = uuid.NewString(), "", ""
	a.Template = uuid.New()
	if _, e := q.AppendShopCatalog(ctx, id, id, id, ShopCatalog{Shops: []ShopProduct{a}, Templates: []ShopProduct{}}, func(string) bool { return true }); !errors.Is(e, pgx.ErrNoRows) {
		t.Fatal("不能保存不属于本款的默认套图", e)
	}
	// 首店不设默认，第二家沿用已保存的默认套图，实际生成时两家共用本次选择。
	a.Template = uuid.Nil
	catalog, e := q.AppendShopCatalog(ctx, id, id, id, ShopCatalog{Shops: []ShopProduct{a, b}, Templates: []ShopProduct{}}, func(string) bool { return true })
	if e != nil {
		t.Fatal("保存刊登配置", e)
	}
	// 第二家店过期后仍可新增公共模板。不可用店铺的方案必须保持原样。
	onlyA := func(shop string) bool { return shop == a.Shop }
	changedShop := b
	changedShop.Price = "19"
	another := b
	another.Scheme = uuid.NewString()
	for _, rows := range [][]ShopProduct{{a, changedShop}, {a, b, another}} {
		if _, e = q.AppendShopCatalog(ctx, id, id, id, ShopCatalog{Revision: catalog.Revision, Shops: rows}, onlyA); !errors.Is(e, ErrCatalogShopUnavailable) {
			t.Fatal("不可用店铺不允许修改或新增方案", e)
		}
	}
	if _, e = q.AppendShopCatalog(ctx, id, id, id, ShopCatalog{Revision: catalog.Revision, Shops: []ShopProduct{a}}, onlyA); !errors.Is(e, pgx.ErrNoRows) {
		t.Fatal("不可丢弃原有店铺方案", e)
	}
	catalog.Templates = []ShopProduct{plan}
	catalog, e = q.AppendShopCatalog(ctx, id, id, id, catalog, onlyA)
	if e != nil || catalog.Revision != 2 || len(catalog.Shops) != 2 || catalog.Shops[1].Price != b.Price {
		t.Fatal("应保留过期店铺原方案并保存新模板", e)
	}
	shared := d
	shared.ID, shared.Title = uuid.New(), "เสื้อใหม่ เสื้อแขนสั้นลายพิมพ์สำหรับเด็ก"
	shared.ShopProduct = &ShopLink{Shop: a.Shop, Revision: catalog.Revision, Group: uuid.New(), Name: a.Name, Targets: []string{a.Shop, b.Shop}}
	if e = q.SaveDraft(ctx, id, id, shared); e != nil {
		t.Fatal("创建共享稿", e)
	}
	page, e := q.DraftPage(ctx, id, shared.ID, 1, 1, 0)
	var saved Draft
	if e != nil || len(page) != 1 || json.Unmarshal(page[0], &saved) != nil || saved.ShopProduct == nil || len(saved.ShopProduct.Targets) != 2 {
		t.Fatal("目标店铺没有保留", e)
	}
	shop := ShopRow{ID: uuid.New(), ExternalShopID: b.Shop}
	target := DraftTarget{Draft: shared.ID, Shop: shop.ID, Revision: 1}
	legacyCheck, e := q.PreflightDraft(ctx, id, target, shop)
	if e != nil || len(legacyCheck.Reasons) == 0 {
		t.Fatal("不得绕过选店校验", e)
	}
	target.Delivery = &DeliverySelection{CatalogRevision: catalog.Revision, DictionaryShops: []string{a.Shop, b.Shop}}
	config := json.RawMessage(`{"miaoshou":{"cid":"123","deliveryOptionSetType":"default","collectBoxDetailShopList":[{"shopId":12,"site":"TH"}]},"miaoshou_metadata":{"version":2,"site":"TH","cid":"123","fetched_at":"` + time.Now().UTC().Add(-time.Minute).Format(time.RFC3339) + `","warehouses":{"12":"112"}}}`)
	checked, e := q.PreflightDelivery(ctx, id, target, shop, b, config)
	if e != nil || len(checked.Reasons) > 0 || checked.Digest == "" {
		t.Fatal("独立目标预检", e, checked.Reasons)
	}
	if _, e = q.PreflightDelivery(ctx, id, target, shop, a, config); !errors.Is(e, pgx.ErrNoRows) {
		t.Fatal("跨店替换方案应被拒绝", e)
	}

	d.Design, d.Code, d.ID = uuid.New(), "124", uuid.New()
	for _, stmt := range []string{
		`INSERT INTO app.design_versions(id,org_id,design_id,version_no,face_mode,state) VALUES($1,$2,$2,2,'pair','approved')`,
		`INSERT INTO app.reviews(id,org_id,design_version_id,reviewer_id,decision,evidence_snapshot,request_key) VALUES($1,$2,$1,$2,'approve','{}','pair')`,
		`INSERT INTO app.print_codes(id,org_id,code,design_version_id,review_id,issued_at) VALUES($1,$2,'124',$1,$1,now())`,
	} {
		if _, err = tx.Exec(ctx, stmt, d.Design, id); err != nil {
			t.Fatal(err)
		}
	}
	d.Images[0].Transform = json.RawMessage(`{"side":"front","x":0.25,"y":0.5,"width":0.3,"height":0.3,"placements":[{"side":"front"},{"side":"back"}]}`)
	if err = q.SaveDraft(ctx, id, id, d); err != nil {
		t.Fatal("双面同框主图允许单面选色图", err)
	}
	d.ID, d.Images[0].Transform = uuid.New(), d.Images[1].Transform
	if err = q.SaveDraft(ctx, id, id, d); !errors.Is(err, pgx.ErrNoRows) {
		t.Fatal("双面稿缺少实贴图应拦截", err)
	}

	// 原位更新、换底图、移除图位都不能改动已出稿内容，旧客户端的并发保存也不能覆盖新值。
	before, err := q.DraftPage(ctx, id, shared.ID, 1, 1, 0)
	if err != nil || len(before) != 1 {
		t.Fatal("读取既有发布稿", err)
	}
	replacement, _ := json.Marshal([]map[string]interface{}{
		{"slot_key": "a", "kind": "main", "sort_no": 0, "base_asset_id": foreign, "regions": []string{}},
		{"slot_key": "b", "kind": "detail", "sort_no": 1, "base_asset_id": id, "regions": []string{}},
	})
	set, err := q.CatalogOverwriteTemplate(ctx, org, org, "test", "新名称", 1, 1, replacement)
	if err != nil || set.RowVersion != 2 || set.Name != "新名称" {
		t.Fatal("原位更新套图", err, set)
	}
	slots, err := q.CatalogListTemplateSlots(ctx, org, org)
	if err != nil || len(slots) != 2 || slots[0].SlotKey != "a" || slots[0].ID == org || slots[0].BaseAssetID.Bytes != foreign {
		t.Fatal("换底图不能覆盖旧稿引用", err, slots)
	}
	if _, err = q.CatalogOverwriteTemplate(ctx, org, org, "test", "过期", 1, 1, replacement); !errors.Is(err, pgx.ErrNoRows) {
		t.Fatal("并发写入应被拒绝", err)
	}
	original, _ := json.Marshal([]map[string]interface{}{
		{"slot_key": "a", "kind": "sku", "sort_no": 0, "base_asset_id": id, "regions": []string{}},
	})
	if _, err = q.CatalogOverwriteTemplate(ctx, org, org, "test", "再更新", 2, 1, original); err != nil {
		t.Fatal("再次保存", err)
	}
	slots, err = q.CatalogListTemplateSlots(ctx, org, org)
	if err != nil || len(slots) != 1 || slots[0].ID != org {
		t.Fatal("移除图位后只应展示当前内容", err)
	}
	versions, err := q.CatalogListTemplateVersions(ctx, org, org)
	if err != nil || len(versions) != 1 || versions[0].ID != org {
		t.Fatal("保存不应产生新模板版本", err)
	}
	after, err := q.DraftPage(ctx, id, shared.ID, 1, 1, 0)
	if err != nil || len(after) != 1 || string(after[0]) != string(before[0]) {
		t.Fatal("原发布稿不应变化", err)
	}
	// 模拟旧数据，已绑定的店铺和公共模板自动跟随套图，未设默认的店铺保持空白。
	currentID := uuid.New()
	if _, err = q.CatalogCreateTemplateVersion(ctx, AppTemplateVersion{ID: pgtype.UUID{Bytes: currentID, Valid: true}, OrgID: org, SetID: org, VersionNo: 2, LayoutSchema: 1}); err != nil {
		t.Fatal(err)
	}
	for _, revision := range []int{0, catalog.Revision} {
		doc, err := q.ShopCatalog(ctx, id, id, revision)
		if err != nil || doc.Revision != catalog.Revision || len(doc.Shops) != 2 || doc.Shops[0].Template != uuid.Nil || doc.Shops[1].Template != currentID || doc.Shops[1].Warehouse != b.Warehouse || len(doc.Templates) != 1 || doc.Templates[0].Template != currentID {
			t.Fatal("旧绑定应自动使用同套图当前内容", err)
		}
	}
	// 一次性接入原来已冻结的旧数据，其后的保存始终使用同一条可写记录。
	if _, err = tx.Exec(ctx, "UPDATE app.template_versions SET frozen_at=now() WHERE id=$1", currentID); err != nil {
		t.Fatal(err)
	}
	for i := int64(3); i <= 4; i++ {
		if _, err = q.CatalogOverwriteTemplate(ctx, org, org, "test", "兼容旧数据", i, 1, original); err != nil {
			t.Fatal(err)
		}
	}
	versions, err = q.CatalogListTemplateVersions(ctx, org, org)
	if err != nil || len(versions) != 3 || !versions[1].FrozenAt.Valid || versions[2].FrozenAt.Valid {
		t.Fatal("旧冻结记录只能接入一次", err)
	}
	live := uuid.UUID(versions[2].ID.Bytes)
	fresh := shared
	fresh.ID, fresh.Template = uuid.New(), live
	fresh.Images = append([]DraftImage(nil), shared.Images...)
	slots, err = q.CatalogListTemplateSlots(ctx, org, versions[2].ID)
	if err != nil || len(slots) != 1 {
		t.Fatal("旧套图接入后图位异常", err)
	}
	for i := range fresh.Images {
		fresh.Images[i].Slot = uuid.UUID(slots[0].ID.Bytes)
	}
	if err = q.SaveDraft(ctx, id, id, fresh); err != nil {
		t.Fatal("老店铺配置使用新图位生成共享稿", err)
	}
	if err = q.CatalogArchiveTemplateSet(ctx, org, org); err != nil {
		t.Fatal(err)
	}
	if _, err = q.CatalogOverwriteTemplate(ctx, org, org, "test", "误覆盖", 5, 1, original); !errors.Is(err, pgx.ErrNoRows) {
		t.Fatal("不允许更新已删除模板", err)
	}
}

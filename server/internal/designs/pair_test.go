package designs

import (
	"context"
	"errors"
	"os"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"tapams/server/internal/compliance"
	"tapams/server/internal/db"
	"tapams/server/internal/identity"
)

func TestPairApprovedDesigns(t *testing.T) {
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
	org := uuid.New()
	seed := `
 INSERT INTO app.organizations(id,code,name,timezone,state) VALUES($1,$1::uuid::text,'测试','Asia/Shanghai','active');
 INSERT INTO app.users(id,auth_subject,display_name,state) VALUES($1,$1::uuid::text,'测试','active');
 INSERT INTO app.members(id,org_id,user_id,role,state) VALUES($1,$1,$1,'admin','active');
 INSERT INTO app.batches(id,org_id,kind,request_key,request_hash,created_by,selection,state) VALUES($1,$1,'upload','sample','test',$1,'{}','created');
 INSERT INTO app.source_items(id,org_id,channel,source_key,batch_id,route,captured_at,metadata) VALUES($1,$1,'upload','sample',$1,'direct',now(),'{}')`
	for _, stmt := range strings.Split(seed, ";") {
		if _, err = tx.Exec(ctx, stmt, org); err != nil {
			t.Fatal(err)
		}
	}
	if _, err = tx.Exec(ctx, "SET LOCAL ROLE tapams_api"); err != nil {
		t.Fatal(err)
	}
	q := db.New(tx)
	if err = q.BindOrganization(ctx, org.String()); err != nil {
		t.Fatal(err)
	}
	scope := identity.NewBackgroundScope(q, org, org)
	svc, checks := New(nil), compliance.New()
	in := PairInput{Front: uuid.New(), Back: uuid.New(), Confirm: true}
	for id, side := range map[uuid.UUID]string{in.Front: "front", in.Back: "back"} {
		for _, stmt := range []string{
			`INSERT INTO app.assets(id,org_id,kind,bucket,object_key,sha256,mime_type,size_bytes,width_px,height_px,has_alpha,state,verified_at)
			VALUES($1,$2,'print_art','test',$3,decode(repeat('a',64),'hex'),'image/png',100,1000,1000,true,'ready',now())`,
			`INSERT INTO app.designs(id,org_id,source_id,origin,label) VALUES($1,$2,$2,'uploaded',$3)`,
			`INSERT INTO app.design_versions(id,org_id,design_id,version_no,face_mode,state) VALUES($1,$2,$1,1,$3,'draft')`,
			`INSERT INTO app.design_faces(id,org_id,design_version_id,side,art_asset_id,quality) VALUES($1,$2,$1,$3,$1,'{}')`,
		} {
			if _, err = tx.Exec(ctx, stmt, id, org, side); err != nil {
				t.Fatal(err)
			}
		}
		if _, err = checks.Review(ctx, scope, id, compliance.ReviewInput{Decision: "approve"}); err != nil {
			t.Fatal(err)
		}
	}
	if _, err = svc.Pair(ctx, scope, checks, PairInput{Front: in.Back, Back: in.Front, Confirm: true}); !errors.Is(err, ErrConflict) {
		t.Fatal("不得颠倒正背", err)
	}
	pair, err := svc.Pair(ctx, scope, checks, in)
	if err != nil || pair.PrintCode != "100003" {
		t.Fatal("双面发号", pair, err)
	}
	if again, err := svc.Pair(ctx, scope, checks, in); err != nil || again != pair {
		t.Fatal("相同配对必须复用编号", err)
	}
	var count int
	if err := tx.QueryRow(ctx, `SELECT count(*) FROM app.design_faces WHERE org_id=$1 AND design_version_id=$2
		AND quality->>'paired_from_version_id'=art_asset_id::text`, org, pair.VersionID).Scan(&count); err != nil || count != 2 {
		t.Fatal("两面应保留原编号对应的资产", err)
	}
	left := PartInput{"左胸小标", "front", in.Front, "front"}
	sleeve := PartInput{"右袖", "front", in.Back, "back"}
	parts := PairInput{Confirm: true, Parts: []PartInput{left, sleeve}}
	custom, err := svc.Pair(ctx, scope, checks, parts)
	if err != nil || custom.PrintCode == "" || custom.PrintCode == pair.PrintCode {
		t.Fatal("同面多个部位使用独立编号", custom, err)
	}
	parts.Parts = []PartInput{sleeve, left}
	if again, err := svc.Pair(ctx, scope, checks, parts); err != nil || again != custom {
		t.Fatal("选择顺序不改变生产编号", err)
	}
	if err := tx.QueryRow(ctx, `SELECT jsonb_array_length(quality->'print_parts') FROM app.design_faces
		WHERE org_id=$1 AND design_version_id=$2 AND side='front'`, org, custom.VersionID).Scan(&count); err != nil || count != 2 {
		t.Fatal("必须保留每个部位的原图快照", err)
	}
	parts.Parts[0].Version = custom.VersionID
	parts.Parts[0].SourceSide = "front"
	if _, err := svc.Pair(ctx, scope, checks, parts); !errors.Is(err, ErrConflict) {
		t.Fatal("不可嵌套生产组合", err)
	}
	parts.Parts = []PartInput{left, {"后领小标", "back", in.Front, "front"}}
	if both, err := svc.Pair(ctx, scope, checks, parts); err != nil || both.PrintCode == custom.PrintCode {
		t.Fatal("同图跨面", err)
	}
}

func TestPartInputs(t *testing.T) {
	p := PartInput{"左胸", "front", uuid.New(), "front"}
	if _, err := orderedParts(PairInput{Confirm: true, Parts: []PartInput{p}}); err != nil {
		t.Fatal(err)
	}
	for _, in := range []PairInput{
		{Confirm: true, Parts: []PartInput{}}, {Parts: []PartInput{p}},
		{Confirm: true, Parts: []PartInput{p, p}}, {Confirm: true, Front: p.Version, Parts: []PartInput{p}},
		{Confirm: true, Parts: []PartInput{{" 左胸", "front", p.Version, "front"}}},
		{Confirm: true, Parts: []PartInput{{"左袖", "wrong", p.Version, "front"}}},
	} {
		if _, err := orderedParts(in); !errors.Is(err, ErrInvalid) {
			t.Fatal("无效部位应拒绝", in)
		}
	}
}

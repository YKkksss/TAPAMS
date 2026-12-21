package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"tapams/server/internal/identity"
	"tapams/server/internal/queue"
	"tapams/server/internal/tasks"
)

// 该测试只使用独立数据库，显式设置 P03_E2E=1 才运行。
func TestSubmissionPermitPostgresAPIEndToEnd(t *testing.T) {
	t.Run("正常回报", func(t *testing.T) { testPermit(t, false) })
	t.Run("许可后掉线", func(t *testing.T) { testPermit(t, true) })
}
func testPermit(t *testing.T, lost bool) {
	if os.Getenv("P03_E2E") != "1" {
		t.Skip("未启用 P03 PostgreSQL/API 端到端测试")
	}
	apiURL, seedURL := os.Getenv("P03_E2E_DATABASE_URL"), os.Getenv("P03_E2E_SEED_DATABASE_URL")
	if apiURL == "" || seedURL == "" {
		t.Fatal("P03_E2E_DATABASE_URL 和 P03_E2E_SEED_DATABASE_URL 必须同时设置")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	key, err := identity.LoadKey()
	if err != nil {
		t.Fatal(err)
	}
	apiPool, err := pgxpool.New(ctx, apiURL)
	if err != nil {
		t.Fatal(err)
	}
	defer apiPool.Close()
	seedPool, err := pgxpool.New(ctx, seedURL)
	if err != nil {
		t.Fatal(err)
	}
	defer seedPool.Close()

	org, member, user := uuid.New(), uuid.New(), uuid.New()
	seedOrganization(t, ctx, seedPool, org, member, user, "p03-permit")
	defer cleanupTaskOrganization(t, context.Background(), seedPool, org, user)

	router := RouterWithTasks(func(context.Context) error { return nil }, identity.NewLegacy(apiPool, key), nil, tasks.New())
	server := httptest.NewServer(router)
	defer server.Close()
	client := server.Client()
	token := loginTaskE2E(t, client, server.URL, key, org, member, "p03-permit-device").access
	shopID, stepID, publicationID := seedPermitFixtures(t, ctx, seedPool, org, member)
	response := jsonRequestE2E(t, client, http.MethodPost, server.URL+"/api/v1/device-tasks/claim", token, uuid.NewString(), map[string]any{"available_capabilities": []string{"browser_submit"}})
	if response.StatusCode != http.StatusOK {
		t.Fatalf("browser_submit 领取失败: status=%d body=%s", response.StatusCode, readBodyE2E(response))
	}
	var assignment tasks.Assignment
	if err := json.NewDecoder(response.Body).Decode(&assignment); err != nil {
		response.Body.Close()
		t.Fatal(err)
	}
	response.Body.Close()
	payloadHash := strings.Repeat("a", 64)
	requestBody := map[string]any{
		"attempt_id": assignment.AttemptID, "generation": assignment.Generation, "lease_token": assignment.LeaseToken,
		"publication_id": publicationID, "shop_id": shopID, "payload_hash": payloadHash,
	}
	if assignment.StepID != stepID {
		t.Fatal("领取步骤不匹配")
	}
	path := server.URL + "/api/v1/device-tasks/" + stepID.String() + "/submission-permit"
	keyID := uuid.NewString()
	requestBody["payload_hash"] = strings.Repeat("b", 64)
	assertTaskStatus(t, client, "POST", path, token, keyID, requestBody, 409)
	requestBody["payload_hash"] = payloadHash
	permit := requestPermitE2E(t, client, server.URL, token, assignment.StepID, keyID, requestBody)
	permitAgain := requestPermitE2E(t, client, server.URL, token, assignment.StepID, keyID, requestBody)
	if permit.CallID == uuid.Nil || permit.CallID != permitAgain.CallID {
		t.Fatalf("提交许可幂等失败: first=%+v second=%+v", permit, permitAgain)
	}

	assertTaskStatus(t, client, "POST", path, token, uuid.NewString(), requestBody, 409)
	if lost {
		if os.Getenv("QUEUE_E2E_DATABASE_URL") == "" {
			t.Skip("未设置独立 Worker 数据库")
		}
		tx, err := seedPool.Begin(ctx)
		if err != nil {
			t.Fatal(err)
		}
		defer tx.Rollback(ctx)
		if _, err = tx.Exec(ctx, `SELECT set_config('app.org_id',$1,true)`, org.String()); err != nil {
			t.Fatal(err)
		}
		if _, err = tx.Exec(ctx, `UPDATE app.step_attempts SET lease_until=now()-interval '1 second' WHERE id=$1`, assignment.AttemptID); err != nil {
			t.Fatal(err)
		}
		if err = tx.Commit(ctx); err != nil {
			t.Fatal(err)
		}
		worker, err := pgxpool.New(ctx, os.Getenv("QUEUE_E2E_DATABASE_URL"))
		if err != nil {
			t.Fatal(err)
		}
		defer worker.Close()
		if err = queue.Recover(ctx, worker); err != nil {
			t.Fatal(err)
		}
		res := jsonRequestE2E(t, client, "GET", server.URL+"/api/v1/batches/"+assignment.BatchID.String(), token, "", nil)
		defer res.Body.Close()
		var b tasks.Batch
		if err = json.NewDecoder(res.Body).Decode(&b); err != nil || b.Publications.Uncertain != 1 || b.Steps.Uncertain != 1 {
			t.Fatalf("失联后未进入待核对: %+v %v", b, err)
		}
		assertTaskStatus(t, client, "POST", path, token, uuid.NewString(), requestBody, 409)
		return
	}
	missingCall := map[string]any{"attempt_id": assignment.AttemptID, "generation": assignment.Generation, "lease_token": assignment.LeaseToken, "outcome": "succeeded"}
	assertTaskStatus(t, client, http.MethodPost, server.URL+"/api/v1/device-tasks/"+assignment.StepID.String()+"/result", token, "", missingCall, http.StatusBadRequest)
	result := missingCall
	result["call_id"] = permit.CallID
	resultResponse := jsonRequestE2E(t, client, http.MethodPost, server.URL+"/api/v1/device-tasks/"+assignment.StepID.String()+"/result", token, "", result)
	defer resultResponse.Body.Close()
	if resultResponse.StatusCode != http.StatusOK {
		t.Fatalf("带 call_id 的结果回传失败: status=%d body=%s", resultResponse.StatusCode, readBodyE2E(resultResponse))
	}
	step := returnTaskE2E(t, client, server.URL, token, stepID, result)
	if step.State != "waiting_external" {
		t.Fatal("受理不等于发布")
	}
	assertTaskStatus(t, client, "POST", path, token, uuid.NewString(), requestBody, 409)
}

func requestPermitE2E(t *testing.T, client *http.Client, baseURL, token string, stepID uuid.UUID, requestKey string, body map[string]any) tasks.Permit {
	t.Helper()
	response := jsonRequestE2E(t, client, http.MethodPost, baseURL+"/api/v1/device-tasks/"+stepID.String()+"/submission-permit", token, requestKey, body)
	defer response.Body.Close()
	if response.StatusCode != http.StatusCreated {
		t.Fatalf("申请提交许可失败: status=%d body=%s", response.StatusCode, readBodyE2E(response))
	}
	var permit tasks.Permit
	if err := json.NewDecoder(response.Body).Decode(&permit); err != nil {
		t.Fatal(err)
	}
	return permit
}

func seedPermitFixtures(t *testing.T, ctx context.Context, pool *pgxpool.Pool, org, member uuid.UUID) (shopID, stepID, publicationID uuid.UUID) {
	t.Helper()
	integrationID, batchID := uuid.New(), uuid.New()
	shopID, stepID, publicationID = uuid.New(), uuid.New(), uuid.New()
	productID := uuid.New()
	tx, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	if _, err = tx.Exec(ctx, `SELECT set_config('app.org_id', $1, true)`, org.String()); err != nil {
		t.Fatal(err)
	}
	// 使用完整外键链，不关闭约束。各表只创建一条记录，测试标识可复用。
	queries := []struct {
		query string
		args  []any
	}{
		{`INSERT INTO app.integrations (id,org_id,provider,account_key,credential_ref,state) VALUES ($1,$2,'test','permit-test','secret-ref','active')`, []any{integrationID, org}},
		{`INSERT INTO app.shops (id,org_id,integration_id,platform,site,external_shop_id,name,auth_state) VALUES ($1,$2,$3,'temu','th','permit-shop','测试店铺','active')`, []any{shopID, org, integrationID}},
		{`INSERT INTO app.batches (id,org_id,kind,request_key,request_hash,created_by,selection,state) VALUES ($1,$2,'publish','p03-permit-batch',decode(repeat('a',64),'hex'),$3,'{}','created')`, []any{batchID, org, member}},
		{`INSERT INTO app.device_shops(id,org_id,device_id,shop_id,binding_key,enabled,verified_at) SELECT gen_random_uuid(),$1,id,$2,'fixture',true,now() FROM app.devices WHERE org_id=$1 AND device_key='p03-permit-device'`, []any{org, shopID}},
		{`INSERT INTO app.source_items(id,org_id,channel,source_key,batch_id,route,captured_at,metadata) VALUES($1,$2,'upload','sample',$3,'direct',now(),'{}')`, []any{productID, org, batchID}},
		{`INSERT INTO app.designs(id,org_id,source_id,origin) VALUES($1,$2,$1,'uploaded')`, []any{productID, org}},
		{`INSERT INTO app.design_versions(id,org_id,design_id,version_no,face_mode,state) VALUES($1,$2,$1,1,'front','approved')`, []any{productID, org}},
		{`INSERT INTO app.reviews(id,org_id,design_version_id,reviewer_id,decision,evidence_snapshot,request_key) VALUES($1,$2,$1,$3,'approve','{}','test')`, []any{productID, org, member}},
		{`INSERT INTO app.print_codes(id,org_id,code,design_version_id,review_id,issued_at) VALUES($1,$2,'123',$1,$1,now())`, []any{productID, org}},
		{`INSERT INTO app.styles(id,org_id,style_code,name) VALUES($1,$2,'test','test')`, []any{productID, org}},
		{`INSERT INTO app.style_versions(id,org_id,style_id,version_no,platform,site,category_id,price,currency,weight_g,logistics,attributes,schema_version) VALUES($1,$2,$1,1,'test','th','1',1,'THB',1,'{}','{}','1')`, []any{productID, org}},
		{`INSERT INTO app.template_sets(id,org_id,style_id,set_key,name) VALUES($1,$2,$1,'test','test')`, []any{productID, org}},
		{`INSERT INTO app.template_versions(id,org_id,set_id,version_no,layout_schema) VALUES($1,$2,$1,1,1)`, []any{productID, org}},
		{`INSERT INTO app.title_rules(id,org_id,rule_key,version_no,locale,phrases,patterns,restrictions) VALUES($1,$2,'test',1,'th','{}','{}','{}')`, []any{productID, org}},
		{`INSERT INTO app.products(id,org_id,product_key,version_no,batch_id,style_version_id,template_version_id,print_code_id,title_rule_id,title_th,state,frozen_at) VALUES($1,$2,$1,1,$3,$1,$1,$1,$1,'test','frozen',now())`, []any{productID, org, batchID}},
		{`INSERT INTO app.steps (id,org_id,batch_id,step_key,kind,executor,required_capability,shop_id,state,input) VALUES ($1,$2,$3,'permit-step','publish','local','browser_submit',$4,'queued',jsonb_build_object('binding_key','fixture','payload_hash',repeat('a',64),'shop_id',$4::uuid,'publication_id',$5::uuid,'product_id',$6::uuid,'asset_ids','[]'::jsonb))`, []any{stepID, org, batchID, shopID, publicationID, productID}},
		{`INSERT INTO app.publications (id,org_id,batch_id,product_id,shop_id,step_id,state,shop_snapshot) VALUES ($1,$2,$3,$4,$5,$6,'queued','{}')`, []any{publicationID, org, batchID, productID, shopID, stepID}},
	}
	for _, item := range queries {
		if _, err = tx.Exec(ctx, item.query, item.args...); err != nil {
			t.Fatal(err)
		}
	}
	if err = tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	return shopID, stepID, publicationID
}

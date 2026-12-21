package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"sync"
	"tapams/server/internal/queue"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"tapams/server/internal/identity"
	"tapams/server/internal/tasks"
)

// 该测试只使用独立数据库，显式设置 P03_E2E=1 才运行。
func TestTasksPostgresAPIEndToEnd(t *testing.T) {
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

	orgA, memberA, userA := uuid.New(), uuid.New(), uuid.New()
	orgB, memberB, userB := uuid.New(), uuid.New(), uuid.New()
	seedOrganization(t, ctx, seedPool, orgA, memberA, userA, "p03-e2e-a")
	seedOrganization(t, ctx, seedPool, orgB, memberB, userB, "p03-e2e-b")
	defer cleanupTaskOrganization(t, context.Background(), seedPool, orgA, userA)
	defer cleanupTaskOrganization(t, context.Background(), seedPool, orgB, userB)

	router := RouterWithTasks(func(context.Context) error { return nil }, identity.NewLegacy(apiPool, key), nil, tasks.NewWithLease(250*time.Millisecond))
	server := httptest.NewServer(router)
	defer server.Close()
	client := server.Client()

	sessionA1 := loginTaskE2E(t, client, server.URL, key, orgA, memberA, "p03-device-a1")
	sessionA2 := loginTaskE2E(t, client, server.URL, key, orgA, memberA, "p03-device-a2")
	sessionB := loginTaskE2E(t, client, server.URL, key, orgB, memberB, "p03-device-b")

	stepConcurrent := seedTaskStep(t, ctx, seedPool, orgA, memberA, "concurrent")

	// 两个设备同时领取同一个步骤时，数据库锁只允许一个请求成功。
	type claimOutcome struct {
		assignment tasks.Assignment
		status     int
		err        error
		token      string
		key        string
	}
	results := make(chan claimOutcome, 2)
	var wg sync.WaitGroup
	for index, token := range []string{sessionA1.access, sessionA2.access} {
		wg.Add(1)
		go func(token string, index int) {
			defer wg.Done()
			key := uuid.NewString()
			assignment, status, body, err := claimTaskHTTP(client, server.URL, token, key, "claim-concurrent")
			if err == nil && status != http.StatusOK && status != http.StatusNoContent {
				err = errors.New(body)
			}
			results <- claimOutcome{assignment: assignment, status: status, err: err, token: token, key: key}
		}(token, index)
	}
	wg.Wait()
	close(results)
	wins := 0
	var winner tasks.Assignment
	var winnerToken string
	var winnerKey string
	for result := range results {
		if result.err != nil {
			t.Fatal(result.err)
		}
		if result.status == http.StatusOK {
			wins++
			winner = result.assignment
			winnerToken = result.token
			winnerKey = result.key
		}
	}
	if wins != 1 || winner.StepID != stepConcurrent {
		t.Fatalf("并发领取未返回目标步骤: %s", winner.StepID)
	}
	// 通过任务的设备 ID 查询本地会话，确保后续只由实际领取设备提交。
	if winner.StepID == uuid.Nil {
		t.Fatal("并发领取没有成功者")
	}
	if winnerToken == "" || winnerKey == "" {
		t.Fatal("并发领取没有成功者")
	}

	// 同一个幂等键只能复用原尝试，不会创建第二个尝试。
	reissued, status, body, err := claimTaskHTTP(client, server.URL, winnerToken, winnerKey, "claim-concurrent")
	if err != nil || status != http.StatusOK {
		t.Fatalf("首次幂等领取失败: status=%d body=%s err=%v", status, body, err)
	}
	reissuedAgain, status, body, err := claimTaskHTTP(client, server.URL, winnerToken, winnerKey, "claim-concurrent")
	if err != nil || status != http.StatusOK || reissued.AttemptID != reissuedAgain.AttemptID {
		t.Fatalf("同幂等键未复用尝试: status=%d err=%v", status, err)
	}

	// 旧代次必须拒绝，正确结果回传后再次回传相同内容必须幂等成功。
	assertTaskStatus(t, client, http.MethodPost, server.URL+"/api/v1/device-tasks/"+winner.StepID.String()+"/heartbeat", winnerToken, "", map[string]any{
		"attempt_id": reissuedAgain.AttemptID, "generation": reissuedAgain.Generation + 1, "lease_token": reissuedAgain.LeaseToken, "progress": 50,
	}, http.StatusConflict)
	resultBody := map[string]any{"attempt_id": reissuedAgain.AttemptID, "generation": reissuedAgain.Generation, "lease_token": reissuedAgain.LeaseToken, "outcome": "succeeded"}
	firstResult := returnTaskE2E(t, client, server.URL, winnerToken, winner.StepID, resultBody)
	secondResult := returnTaskE2E(t, client, server.URL, winnerToken, winner.StepID, resultBody)
	if firstResult.State != "succeeded" || secondResult.State != "succeeded" || firstResult.ID != secondResult.ID {
		t.Fatalf("相同结果重复回传未幂等: first=%+v second=%+v", firstResult, secondResult)
	}

	// 另一组织无法看到组织 A 的任务；领取接口表现为无任务而不是泄漏步骤信息。
	_, status, body, err = claimTaskHTTP(client, server.URL, sessionB.access, uuid.NewString(), "claim-cross-org")
	if err != nil || status != http.StatusNoContent {
		t.Fatalf("跨组织领取泄漏任务: status=%d body=%s err=%v", status, body, err)
	}

	// 过期租约在续期和回传时均被拒绝。
	stepExpired := seedTaskStep(t, ctx, seedPool, orgA, memberA, "expired")
	expiredKey := uuid.NewString()
	expired, status, body, err := claimTaskHTTP(client, server.URL, winnerToken, expiredKey, "claim-expired")
	if err != nil || status != http.StatusOK || expired.StepID != stepExpired {
		t.Fatalf("领取过期测试任务失败: status=%d body=%s err=%v", status, body, err)
	}
	time.Sleep(450 * time.Millisecond)
	heartbeat := map[string]any{"attempt_id": expired.AttemptID, "generation": expired.Generation, "lease_token": expired.LeaseToken, "progress": 10}
	assertTaskStatus(t, client, http.MethodPost, server.URL+"/api/v1/device-tasks/"+expired.StepID.String()+"/heartbeat", winnerToken, "", heartbeat, http.StatusGone)
	assertTaskStatus(t, client, http.MethodPost, server.URL+"/api/v1/device-tasks/"+expired.StepID.String()+"/result", winnerToken, "", map[string]any{
		"attempt_id": expired.AttemptID, "generation": expired.Generation, "lease_token": expired.LeaseToken, "outcome": "succeeded",
	}, http.StatusGone)
	if _, status, _, _ := claimTaskHTTP(client, server.URL, winnerToken, expiredKey, "expired"); status != 410 {
		t.Fatalf("领取重放复活过期租约: %d", status)
	}
	if os.Getenv("QUEUE_E2E_DATABASE_URL") != "" {
		worker, err := pgxpool.New(ctx, os.Getenv("QUEUE_E2E_DATABASE_URL"))
		if err != nil {
			t.Fatal(err)
		}
		defer worker.Close()
		if err := queue.Recover(ctx, worker); err != nil {
			t.Fatal(err)
		}
	} else {
		t.Log("未提供隔离 Worker 地址，未验证任务回收")
		return
	}
	root := server.URL + "/api/v1"
	batchPath := "/batches/" + expired.BatchID.String()
	path := "/steps/" + stepExpired.String()
	read := func(p string, dest any) {
		res := jsonRequestE2E(t, client, "GET", root+p, winnerToken, "", nil)
		defer res.Body.Close()
		if res.StatusCode != 200 {
			t.Fatalf("读取 %s 失败: %d", p, res.StatusCode)
		}
		if err := json.NewDecoder(res.Body).Decode(dest); err != nil {
			t.Fatal(err)
		}
	}
	var page struct {
		Items []tasks.Batch `json:"items"`
		Next  string        `json:"next_cursor"`
	}
	read("/batches?kind=extract&limit=1", &page)
	if len(page.Items) != 1 || page.Next == "" {
		t.Fatal("分页缺少游标")
	}
	cursor := url.QueryEscape(page.Next)
	first := page.Items[0]
	read("/batches?kind=extract&limit=1&cursor="+cursor, &page)
	if len(page.Items) != 1 || page.Items[0].ID == first.ID || page.Items[0].Steps.Succeeded != 1 {
		t.Fatal("分页或成功数有误")
	}
	assertTaskStatus(t, client, "GET", root+"/batches?state=failed&cursor="+cursor, winnerToken, "", nil, 400)
	assertTaskStatus(t, client, "GET", root+batchPath, sessionB.access, "", nil, 404)
	assertTaskStatus(t, client, "GET", root+batchPath+"/steps", sessionB.access, "", nil, 404)
	var steps struct {
		Items []tasks.Step `json:"items"`
	}
	read(batchPath+"/steps?executor=local&state=waiting_device", &steps)
	if len(steps.Items) != 1 || strings.Join(steps.Items[0].AllowedActions, ",") != "resume" {
		t.Fatal("回收后未允许恢复")
	}
	command := func(p, key string, version int64, reason string, want int) string {
		var body io.Reader
		if reason != "" {
			data, _ := json.Marshal(map[string]string{"reason": reason})
			body = bytes.NewReader(data)
		}
		req, err := http.NewRequest("POST", root+p, body)
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Authorization", "Bearer "+winnerToken)
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Idempotency-Key", key)
		if version != 0 {
			req.Header.Set("If-Match", fmt.Sprintf("\"%d\"", version))
		}
		res, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		raw := readBodyE2E(res)
		if res.StatusCode != want {
			t.Fatalf("%s: 预期 %d 实际 %d: %s", p, want, res.StatusCode, raw)
		}
		return raw
	}
	version := steps.Items[0].RowVersion
	command(path+"/resume", uuid.NewString(), 0, "", 428)
	command(path+"/resume", uuid.NewString(), version+1, "", 412)
	command(path+"/retry", uuid.NewString(), version, "原因", 409)
	command(path+"/resume", uuid.NewString(), version, "", 202)
	next, status, _, err := claimTaskHTTP(client, server.URL, winnerToken, uuid.NewString(), "retry")
	if err != nil || status != 200 || next.Generation <= expired.Generation {
		t.Fatal("恢复后未推进代次")
	}
	assertTaskStatus(t, client, "POST", root+"/device-tasks/"+stepExpired.String()+"/heartbeat", winnerToken, "", heartbeat, 409)
	failed := returnTaskE2E(t, client, server.URL, winnerToken, next.StepID, map[string]any{"attempt_id": next.AttemptID, "generation": next.Generation, "lease_token": next.LeaseToken, "outcome": "failed", "reason": "模拟失败"})
	if strings.Join(failed.AllowedActions, ",") != "retry" {
		t.Fatal("安全失败未允许重试")
	}
	k := uuid.NewString()
	a := command(path+"/retry", k, failed.RowVersion, "重试", 202)
	if command(path+"/retry", k, failed.RowVersion, "重试", 202) != a {
		t.Fatal("控制回执不一致")
	}
	command(path+"/retry", k, failed.RowVersion, "变更", 409)
	command(path+"/retry", uuid.NewString(), failed.RowVersion, "重试", 412)
	var batch tasks.Batch
	read(batchPath, &batch)
	if batch.Steps.Total != 1 || batch.Steps.Pending != 1 {
		t.Fatal("重复计算尝试数")
	}
	command(batchPath+"/cancel", uuid.NewString(), batch.Version, "停止", 202)
	read(batchPath, &batch)
	if batch.State != "cancelled" || batch.Steps.Cancelled != 1 || batch.Finished == nil {
		t.Fatal("取消未生效")
	}
}

type taskSession struct {
	access string
}

func loginTaskE2E(t *testing.T, client *http.Client, baseURL string, key identity.Key, org, member uuid.UUID, device string) taskSession {
	t.Helper()
	code := key.IssueCode(org, member)
	response := jsonRequestE2E(t, client, http.MethodPost, baseURL+"/api/v1/sessions", "", "", map[string]string{
		"organization_code": orgCodeE2E(org), "auth_code": code, "device_key": device, "device_label": "P03 隔离测试设备", "client_version": "p03-e2e",
	})
	defer response.Body.Close()
	if response.StatusCode != http.StatusCreated {
		t.Fatalf("P03 登录失败: status=%d body=%s", response.StatusCode, readBodyE2E(response))
	}
	var value struct {
		AccessToken string `json:"access_token"`
	}
	if err := json.NewDecoder(response.Body).Decode(&value); err != nil {
		t.Fatal(err)
	}
	assertTaskStatus(t, client, "POST", baseURL+"/api/v1/devices/current/heartbeat", value.AccessToken, "", identity.Presence{ClientVersion: "e2e", Capabilities: []string{"extract", "browser_submit"}}, 200)
	return taskSession{access: value.AccessToken}
}

func seedTaskStep(t *testing.T, ctx context.Context, pool *pgxpool.Pool, org, member uuid.UUID, suffix string) uuid.UUID {
	t.Helper()
	batch, step := uuid.New(), uuid.New()
	tx, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	if _, err = tx.Exec(ctx, `SELECT set_config('app.org_id', $1, true)`, org.String()); err != nil {
		t.Fatal(err)
	}
	if _, err = tx.Exec(ctx, `INSERT INTO app.batches (id, org_id, kind, request_key, request_hash, created_by, selection, state)
		VALUES ($1,$2,'extract',$3,$4,$5,'{}','created')`, batch, org, "p03-"+suffix+"-"+uuid.NewString(), make([]byte, 32), member); err != nil {
		t.Fatal(err)
	}
	if _, err = tx.Exec(ctx, `INSERT INTO app.steps (id, org_id, batch_id, step_key, kind, executor, required_capability, state, input)
		VALUES ($1,$2,$3,$4,'extract','local','extract','queued','{}')`, step, org, batch, suffix); err != nil {
		t.Fatal(err)
	}
	if err = tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	return step
}

func claimTaskHTTP(client *http.Client, baseURL, token, key, label string) (tasks.Assignment, int, string, error) {
	body, _ := json.Marshal(map[string]any{"available_capabilities": []string{"extract"}})
	request, err := http.NewRequest(http.MethodPost, baseURL+"/api/v1/device-tasks/claim", bytes.NewReader(body))
	if err != nil {
		return tasks.Assignment{}, 0, "", err
	}
	request.Header.Set("Authorization", "Bearer "+token)
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Idempotency-Key", key)
	response, err := client.Do(request)
	if err != nil {
		return tasks.Assignment{}, 0, "", err
	}
	defer response.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(response.Body, 4096))
	if response.StatusCode != http.StatusOK {
		return tasks.Assignment{}, response.StatusCode, string(raw), nil
	}
	var assignment tasks.Assignment
	if err := json.Unmarshal(raw, &assignment); err != nil {
		return tasks.Assignment{}, response.StatusCode, string(raw), err
	}
	return assignment, response.StatusCode, "", nil
}

func assertTaskStatus(t *testing.T, client *http.Client, method, url, token, key string, body any, want int) {
	t.Helper()
	response := jsonRequestE2E(t, client, method, url, token, key, body)
	defer response.Body.Close()
	if response.StatusCode != want {
		t.Fatalf("P03 状态码不符合预期: want=%d got=%d body=%s", want, response.StatusCode, readBodyE2E(response))
	}
}

func returnTaskE2E(t *testing.T, client *http.Client, baseURL, token string, step uuid.UUID, body any) tasks.Step {
	t.Helper()
	response := jsonRequestE2E(t, client, http.MethodPost, baseURL+"/api/v1/device-tasks/"+step.String()+"/result", token, "", body)
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		t.Fatalf("P03 回传结果失败: status=%d body=%s", response.StatusCode, readBodyE2E(response))
	}
	var value tasks.Step
	if err := json.NewDecoder(response.Body).Decode(&value); err != nil {
		t.Fatal(err)
	}
	return value
}

func cleanupTaskOrganization(t *testing.T, ctx context.Context, pool *pgxpool.Pool, org, user uuid.UUID) {
	t.Helper()
	tx, err := pool.Begin(ctx)
	if err != nil {
		t.Errorf("P03 清理组织失败: %v", err)
		return
	}
	defer tx.Rollback(ctx)
	if _, err = tx.Exec(ctx, `SELECT set_config('app.org_id', $1, true)`, org.String()); err != nil {
		t.Errorf("P03 设置组织上下文失败: %v", err)
		return
	}
	for _, query := range []string{
		`DELETE FROM app.task_commands WHERE org_id=$1`,
		`DELETE FROM app.publication_attempts WHERE org_id=$1`,
		`DELETE FROM app.external_calls WHERE org_id=$1`,
		`DELETE FROM app.publications WHERE org_id=$1`,
		`DELETE FROM app.products WHERE org_id=$1`,
		`DELETE FROM app.title_rules WHERE org_id=$1`,
		`DELETE FROM app.template_versions WHERE org_id=$1`,
		`DELETE FROM app.template_sets WHERE org_id=$1`,
		`DELETE FROM app.style_versions WHERE org_id=$1`,
		`DELETE FROM app.styles WHERE org_id=$1`,
		`DELETE FROM app.print_codes WHERE org_id=$1`,
		`DELETE FROM app.reviews WHERE org_id=$1`,
		`DELETE FROM app.design_versions WHERE org_id=$1`,
		`DELETE FROM app.designs WHERE org_id=$1`,
		`DELETE FROM app.source_items WHERE org_id=$1`,
		`DELETE FROM app.device_shops WHERE org_id=$1`,
		`DELETE FROM app.submission_permits WHERE org_id=$1`,
		`DELETE FROM app.task_events WHERE org_id=$1`,
		`DELETE FROM app.task_claim_requests WHERE org_id=$1`,
		`DELETE FROM app.outbox_events WHERE org_id=$1`,
		`DELETE FROM app.audit_events WHERE org_id=$1`,
		`DELETE FROM app.usage_events WHERE org_id=$1`,
		`DELETE FROM app.step_attempts WHERE org_id=$1`,
		`DELETE FROM app.step_dependencies WHERE org_id=$1`,
		`DELETE FROM app.steps WHERE org_id=$1`,
		`DELETE FROM app.shops WHERE org_id=$1`,
		`DELETE FROM app.integrations WHERE org_id=$1`,
		`DELETE FROM app.batches WHERE org_id=$1`,
		`DELETE FROM app.sessions WHERE org_id=$1`,
		`DELETE FROM app.devices WHERE org_id=$1`,
		`DELETE FROM app.members WHERE org_id=$1`,
	} {
		if _, err = tx.Exec(ctx, query, org); err != nil {
			t.Errorf("P03 清理组织执行 %q 失败: %v", query, err)
			return
		}
	}
	if _, err = tx.Exec(ctx, `DELETE FROM app.users WHERE id=$1`, user); err != nil {
		t.Errorf("P03 清理用户失败: %v", err)
		return
	}
	if _, err = tx.Exec(ctx, `DELETE FROM app.organizations WHERE id=$1`, org); err != nil {
		t.Errorf("P03 清理组织失败: %v", err)
		return
	}
	if err = tx.Commit(ctx); err != nil {
		t.Errorf("P03 提交清理失败: %v", err)
	}
}

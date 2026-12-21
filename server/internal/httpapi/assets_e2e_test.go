package httpapi

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"image"
	"image/color"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"tapams/server/internal/assets"
	"tapams/server/internal/identity"
	"tapams/server/internal/storage"
)

// 该测试需要独立的 PostgreSQL 和 MinIO 环境，显式设置 P02_E2E=1 才运行。
// P02_E2E_DATABASE_URL 使用 API 运行账号，P02_E2E_SEED_DATABASE_URL 使用迁移账号，
// 避免测试为了造数而放宽 API 账号权限。
func TestAssetsPostgresAPIEndToEnd(t *testing.T) {
	if os.Getenv("P02_E2E") != "1" {
		t.Skip("未启用 P02 PostgreSQL/API 端到端测试")
	}
	apiURL := os.Getenv("P02_E2E_DATABASE_URL")
	seedURL := os.Getenv("P02_E2E_SEED_DATABASE_URL")
	if apiURL == "" || seedURL == "" {
		t.Fatal("P02_E2E_DATABASE_URL 和 P02_E2E_SEED_DATABASE_URL 必须同时设置")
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
	if err := apiPool.Ping(ctx); err != nil {
		t.Fatal(err)
	}
	seedPool, err := pgxpool.New(ctx, seedURL)
	if err != nil {
		t.Fatal(err)
	}
	defer seedPool.Close()
	if err := seedPool.Ping(ctx); err != nil {
		t.Fatal(err)
	}

	// 短 TTL 让过期签名场景在隔离测试中可重复验证，不影响普通测试进程。
	t.Setenv("OBJECT_STORAGE_UPLOAD_TTL", "30s")
	t.Setenv("OBJECT_STORAGE_DOWNLOAD_TTL", "1s")
	config, err := storage.ConfigFromEnv()
	if err != nil {
		t.Fatal(err)
	}
	store, err := storage.New(ctx, config)
	if err != nil {
		t.Fatal(err)
	}
	if err := store.EnsureBucket(ctx); err != nil {
		t.Fatal(err)
	}
	objectKeys := make([]string, 0, 2)
	t.Cleanup(func() {
		for _, key := range objectKeys {
			if err := store.Delete(context.Background(), key); err != nil {
				t.Logf("清理测试对象 %s 失败: %v", key, err)
			}
		}
	})

	orgA, memberA := uuid.New(), uuid.New()
	orgB, memberB := uuid.New(), uuid.New()
	userA, userB := uuid.New(), uuid.New()
	seedOrganization(t, ctx, seedPool, orgA, memberA, userA, "p02-e2e-a")
	seedOrganization(t, ctx, seedPool, orgB, memberB, userB, "p02-e2e-b")
	t.Cleanup(func() {
		cleanupOrganization(t, context.Background(), seedPool, orgA, memberA, userA)
		cleanupOrganization(t, context.Background(), seedPool, orgB, memberB, userB)
	})

	router := Router(func(context.Context) error { return nil }, identity.NewLegacy(apiPool, key), assets.New(store))
	server := httptest.NewServer(router)
	defer server.Close()
	client := server.Client()

	tokenA := loginE2E(t, client, server.URL, key, orgA, memberA, "p02-device-a")
	tokenB := loginE2E(t, client, server.URL, key, orgB, memberB, "p02-device-b")
	data := e2ePNG()
	hash := sha256.Sum256(data)
	meta := map[string]any{
		"kind":       "print_art",
		"mime_type":  "image/png",
		"size_bytes": len(data),
		"sha256":     hex.EncodeToString(hash[:]),
	}

	// 正常链路：API 建立元数据，桌面直传对象，API 再核验并签发下载地址。
	first := startUploadE2E(t, client, server.URL, tokenA, "p02-e2e-first", meta)
	objectKeys = append(objectKeys, "org/"+orgA.String()+"/assets/"+first.AssetID.String())
	putObjectE2E(t, client, first.UploadURL, first.Headers, data)
	completed := completeAssetE2E(t, client, server.URL, tokenA, first.AssetID)
	if completed.State != "ready" || completed.WidthPx != 2 || completed.HeightPx != 2 {
		t.Fatalf("完成后的资产元数据不正确: %+v", completed)
	}
	got := getAssetE2E(t, client, server.URL, tokenA, first.AssetID)
	if got.State != "ready" || got.SHA256 != hex.EncodeToString(hash[:]) {
		t.Fatalf("查询到的资产不正确: %+v", got)
	}

	// 组织 B 只能看到自己的数据，不能通过资产 ID 猜到组织 A 的文件。
	assertStatusE2E(t, client, http.MethodGet, server.URL+"/api/v1/assets/"+first.AssetID.String(), tokenB, "", nil, http.StatusNotFound)
	assertStatusE2E(t, client, http.MethodPost, server.URL+"/api/v1/assets/"+first.AssetID.String()+"/download", tokenB, "", nil, http.StatusNotFound)

	// 下载签名过期后，对象存储拒绝访问；重新申请下载地址仍可使用。
	downloadURL := requestDownloadE2E(t, client, server.URL, tokenA, first.AssetID)
	time.Sleep(2 * time.Second)
	response, err := client.Get(downloadURL)
	if err != nil {
		t.Fatal(err)
	}
	if response.StatusCode >= 200 && response.StatusCode < 300 {
		response.Body.Close()
		t.Fatalf("过期下载签名仍可访问，状态码=%d", response.StatusCode)
	}
	response.Body.Close()
	newDownloadURL := requestDownloadE2E(t, client, server.URL, tokenA, first.AssetID)
	response, err = client.Get(newDownloadURL)
	if err != nil {
		t.Fatal(err)
	}
	body, readErr := io.ReadAll(response.Body)
	response.Body.Close()
	if readErr != nil || response.StatusCode < 200 || response.StatusCode >= 300 || !bytes.Equal(body, data) {
		t.Fatalf("重新申请下载地址失败: status=%d err=%v", response.StatusCode, readErr)
	}

	// 上传中断后用同一幂等键重新申请，必须复用同一资产并允许继续上传。
	resumed := startUploadE2E(t, client, server.URL, tokenA, "p02-e2e-resume", meta)
	objectKeys = append(objectKeys, "org/"+orgA.String()+"/assets/"+resumed.AssetID.String())
	assertStatusE2E(t, client, http.MethodPost, server.URL+"/api/v1/assets/"+resumed.AssetID.String()+"/complete", tokenA, "", nil, http.StatusUnprocessableEntity)
	resumedAgain := startUploadE2E(t, client, server.URL, tokenA, "p02-e2e-resume", meta)
	if resumedAgain.AssetID != resumed.AssetID {
		t.Fatalf("恢复上传创建了新资产: first=%s second=%s", resumed.AssetID, resumedAgain.AssetID)
	}
	putObjectE2E(t, client, resumedAgain.UploadURL, resumedAgain.Headers, data)
	if completeAssetE2E(t, client, server.URL, tokenA, resumed.AssetID).State != "ready" {
		t.Fatal("恢复上传完成后资产未就绪")
	}
}

type e2eSession struct {
	AccessToken string `json:"access_token"`
}

func loginE2E(t *testing.T, client *http.Client, baseURL string, key identity.Key, org, member uuid.UUID, device string) string {
	t.Helper()
	code := key.IssueCode(org, member)
	body := map[string]string{
		"organization_code": orgCodeE2E(org),
		"auth_code":         code,
		"device_key":        device,
		"device_label":      "P02 隔离测试设备",
		"client_version":    "p02-e2e",
	}
	response := jsonRequestE2E(t, client, http.MethodPost, baseURL+"/api/v1/sessions", "", "", body)
	defer response.Body.Close()
	if response.StatusCode != http.StatusCreated {
		t.Fatalf("登录失败: status=%d body=%s", response.StatusCode, readBodyE2E(response))
	}
	var session e2eSession
	if err := json.NewDecoder(response.Body).Decode(&session); err != nil {
		t.Fatal(err)
	}
	if session.AccessToken == "" {
		t.Fatal("登录响应缺少 access_token")
	}
	return session.AccessToken
}

func startUploadE2E(t *testing.T, client *http.Client, baseURL, token, requestKey string, body map[string]any) assets.UploadResponse {
	t.Helper()
	response := jsonRequestE2E(t, client, http.MethodPost, baseURL+"/api/v1/assets/uploads", token, requestKey, body)
	defer response.Body.Close()
	if response.StatusCode != http.StatusCreated {
		t.Fatalf("申请上传失败: status=%d body=%s", response.StatusCode, readBodyE2E(response))
	}
	var result assets.UploadResponse
	if err := json.NewDecoder(response.Body).Decode(&result); err != nil {
		t.Fatal(err)
	}
	if result.AssetID == uuid.Nil || result.UploadURL == "" || result.Method != http.MethodPut {
		t.Fatalf("上传票据不完整: %+v", result)
	}
	return result
}

func putObjectE2E(t *testing.T, client *http.Client, uploadURL string, headers map[string]string, data []byte) {
	t.Helper()
	request, err := http.NewRequest(http.MethodPut, uploadURL, bytes.NewReader(data))
	if err != nil {
		t.Fatal(err)
	}
	for key, value := range headers {
		request.Header.Set(key, value)
	}
	response, err := client.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		t.Fatalf("直传对象失败: status=%d body=%s", response.StatusCode, readBodyE2E(response))
	}
}

func completeAssetE2E(t *testing.T, client *http.Client, baseURL, token string, id uuid.UUID) assets.Asset {
	t.Helper()
	response := jsonRequestE2E(t, client, http.MethodPost, baseURL+"/api/v1/assets/"+id.String()+"/complete", token, "", nil)
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		t.Fatalf("完成上传失败: status=%d body=%s", response.StatusCode, readBodyE2E(response))
	}
	var result assets.Asset
	if err := json.NewDecoder(response.Body).Decode(&result); err != nil {
		t.Fatal(err)
	}
	return result
}

func getAssetE2E(t *testing.T, client *http.Client, baseURL, token string, id uuid.UUID) assets.Asset {
	t.Helper()
	response := jsonRequestE2E(t, client, http.MethodGet, baseURL+"/api/v1/assets/"+id.String(), token, "", nil)
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		t.Fatalf("查询资产失败: status=%d body=%s", response.StatusCode, readBodyE2E(response))
	}
	var result assets.Asset
	if err := json.NewDecoder(response.Body).Decode(&result); err != nil {
		t.Fatal(err)
	}
	return result
}

func requestDownloadE2E(t *testing.T, client *http.Client, baseURL, token string, id uuid.UUID) string {
	t.Helper()
	response := jsonRequestE2E(t, client, http.MethodPost, baseURL+"/api/v1/assets/"+id.String()+"/download", token, "", nil)
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		t.Fatalf("申请下载失败: status=%d body=%s", response.StatusCode, readBodyE2E(response))
	}
	var result struct {
		DownloadURL string `json:"download_url"`
	}
	if err := json.NewDecoder(response.Body).Decode(&result); err != nil {
		t.Fatal(err)
	}
	if result.DownloadURL == "" {
		t.Fatal("下载响应缺少 download_url")
	}
	return result.DownloadURL
}

func assertStatusE2E(t *testing.T, client *http.Client, method, url, token, requestKey string, body any, want int) {
	t.Helper()
	response := jsonRequestE2E(t, client, method, url, token, requestKey, body)
	defer response.Body.Close()
	if response.StatusCode != want {
		t.Fatalf("状态码不符合预期: want=%d got=%d body=%s", want, response.StatusCode, readBodyE2E(response))
	}
}

func jsonRequestE2E(t *testing.T, client *http.Client, method, url, token, requestKey string, body any) *http.Response {
	t.Helper()
	var reader io.Reader
	if body != nil {
		encoded, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		reader = bytes.NewReader(encoded)
	}
	request, err := http.NewRequest(method, url, reader)
	if err != nil {
		t.Fatal(err)
	}
	if body != nil {
		request.Header.Set("Content-Type", "application/json")
	}
	if token != "" {
		request.Header.Set("Authorization", "Bearer "+token)
	}
	if requestKey != "" {
		request.Header.Set("Idempotency-Key", requestKey)
	}
	response, err := client.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	return response
}

func readBodyE2E(response *http.Response) string {
	body, _ := io.ReadAll(io.LimitReader(response.Body, 4096))
	return string(body)
}

func e2ePNG() []byte {
	imageData := image.NewRGBA(image.Rect(0, 0, 2, 2))
	imageData.Set(0, 0, color.RGBA{R: 255, A: 255})
	imageData.Set(1, 0, color.RGBA{G: 255, A: 255})
	imageData.Set(0, 1, color.RGBA{B: 255, A: 255})
	imageData.Set(1, 1, color.RGBA{A: 255})
	var buffer bytes.Buffer
	if err := png.Encode(&buffer, imageData); err != nil {
		panic(err)
	}
	return buffer.Bytes()
}

func orgCodeE2E(id uuid.UUID) string {
	return "p02-" + id.String()
}

func seedOrganization(t *testing.T, ctx context.Context, pool *pgxpool.Pool, org, member, user uuid.UUID, suffix string) {
	t.Helper()
	tx, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	if _, err = tx.Exec(ctx, `
		INSERT INTO app.organizations (id, code, name, timezone, state)
		VALUES ($1, $2, $3, 'Asia/Shanghai', 'active')`, org, orgCodeE2E(org), "P02 隔离组织 "+suffix); err != nil {
		t.Fatal(err)
	}
	if _, err = tx.Exec(ctx, `
		INSERT INTO app.users (id, auth_subject, display_name, state)
		VALUES ($1, $2, $3, 'active')`, user, "p02-e2e-user-"+suffix, "P02 测试用户 "+suffix); err != nil {
		t.Fatal(err)
	}
	if _, err = tx.Exec(ctx, `SELECT set_config('app.org_id', $1, true)`, org.String()); err != nil {
		t.Fatal(err)
	}
	if _, err = tx.Exec(ctx, `
		INSERT INTO app.members (id, org_id, user_id, role, state)
		VALUES ($1, $2, $3, 'admin', 'active')`, member, org, user); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}
}

func cleanupOrganization(t *testing.T, ctx context.Context, pool *pgxpool.Pool, org, member, user uuid.UUID) {
	t.Helper()
	tx, err := pool.Begin(ctx)
	if err != nil {
		t.Logf("清理组织 %s 时无法开启事务: %v", org, err)
		return
	}
	defer tx.Rollback(ctx)
	if _, err = tx.Exec(ctx, `SELECT set_config('app.org_id', $1, true)`, org.String()); err != nil {
		t.Logf("清理组织 %s 时无法设置组织上下文: %v", org, err)
		return
	}
	for _, query := range []string{
		`DELETE FROM app.asset_requests WHERE org_id=$1`,
		`DELETE FROM app.assets WHERE org_id=$1`,
		`DELETE FROM app.sessions WHERE org_id=$1`,
		`DELETE FROM app.devices WHERE org_id=$1`,
		`DELETE FROM app.members WHERE org_id=$1`,
	} {
		if _, err = tx.Exec(ctx, query, org); err != nil {
			t.Logf("清理组织 %s 时执行 %q 失败: %v", org, query, err)
			return
		}
	}
	if _, err = tx.Exec(ctx, `DELETE FROM app.users WHERE id=$1`, user); err != nil {
		t.Logf("清理用户 %s 失败: %v", user, err)
		return
	}
	if _, err = tx.Exec(ctx, `DELETE FROM app.organizations WHERE id=$1`, org); err != nil {
		t.Logf("清理组织 %s 失败: %v", org, err)
		return
	}
	if err := tx.Commit(ctx); err != nil {
		t.Logf("提交组织 %s 清理失败: %v", org, err)
	}
}

package httpapi

import (
	"bufio"
	"context"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"tapams/server/internal/events"
	"tapams/server/internal/identity"
)

// 该测试只使用独立数据库，显式设置 P03_E2E=1 才运行。
func TestEventsPostgresAPIEndToEnd(t *testing.T) {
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
	seedOrganization(t, ctx, seedPool, orgA, memberA, userA, "p03-events-a")
	seedOrganization(t, ctx, seedPool, orgB, memberB, userB, "p03-events-b")
	defer cleanupTaskOrganization(t, context.Background(), seedPool, orgA, userA)
	defer cleanupTaskOrganization(t, context.Background(), seedPool, orgB, userB)

	sequenceA1 := insertEventE2E(t, ctx, seedPool, orgA, `{"name":"a1"}`)
	_ = insertEventE2E(t, ctx, seedPool, orgB, `{"name":"b1"}`)
	sequenceA2 := insertEventE2E(t, ctx, seedPool, orgA, `{"name":"a2"}`)

	router := RouterWithTasksAndEvents(func(context.Context) error { return nil }, identity.NewLegacy(apiPool, key), nil, nil, events.New(identity.NewLegacy(apiPool, key)))
	gateway := os.Getenv("P03_E2E_GATEWAY")
	server := httptest.NewUnstartedServer(router)
	server.Config.WriteTimeout = 30 * time.Second
	if gateway != "" {
		server.Listener.Close()
		server.Listener, err = net.Listen("tcp", ":8080")
		if err != nil {
			t.Fatal(err)
		}
	}
	server.Start()
	base := server.URL
	if gateway != "" {
		base = gateway
	}
	defer server.Close()
	client := server.Client()
	token := loginTaskE2E(t, client, base, key, orgA, memberA, "p03-events-device").access

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, base+"/api/v1/events", nil)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Last-Event-ID", fmt.Sprintf("evt-%d", sequenceA1))
	response, err := client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	if response.StatusCode != http.StatusOK || response.Header.Get("Content-Type") != "text/event-stream" {
		response.Body.Close()
		t.Fatalf("SSE 响应不符合约定: status=%d content-type=%q", response.StatusCode, response.Header.Get("Content-Type"))
	}
	block := readSSEBlock(t, response.Body)
	response.Body.Close()
	if !strings.Contains(block, fmt.Sprintf("evt-%d", sequenceA2)) || strings.Contains(block, `"name":"a1"`) || strings.Contains(block, `"name":"b1"`) {
		t.Fatalf("Last-Event-ID 补发结果错误: %s", block)
	}

	req.Header.Set("Last-Event-ID", "evt-9223372036854775807")
	response, err = client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	reset := readSSEBlock(t, response.Body)
	response.Body.Close()
	if !strings.Contains(reset, "snapshot.required") {
		t.Fatal("游标失效未提醒补查")
	}
	req.Header.Set("Last-Event-ID", fmt.Sprintf("evt-%d", sequenceA2))
	response, err = client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	if gateway != "" {
		time.Sleep(32 * time.Second)
	}
	id := seedTaskStep(t, ctx, seedPool, orgA, memberA, "stream")
	scanner := bufio.NewScanner(response.Body)
	for scanner.Scan() {
		line := scanner.Text()
		if strings.Contains(line, "lease_token") {
			t.Fatal("事件泄露租约")
		}
		if strings.Contains(line, id.String()) {
			return
		}
	}
	t.Fatalf("未收到真实步骤事件: %v", scanner.Err())
}

func insertEventE2E(t *testing.T, ctx context.Context, pool *pgxpool.Pool, org uuid.UUID, payload string) int64 {
	t.Helper()
	var sequence int64
	tx, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	if _, err = tx.Exec(ctx, `SELECT set_config('app.org_id', $1, true)`, org.String()); err != nil {
		t.Fatal(err)
	}
	if err = tx.QueryRow(ctx, `INSERT INTO app.task_events (org_id,event_type,payload) VALUES ($1,'batch.changed',$2::jsonb) RETURNING sequence_id`, org, payload).Scan(&sequence); err != nil {
		t.Fatal(err)
	}
	if err = tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	return sequence
}

func readSSEBlock(t *testing.T, body io.Reader) string {
	t.Helper()
	scanner := bufio.NewScanner(body)
	var lines []string
	for scanner.Scan() {
		line := scanner.Text()
		if line == "" && len(lines) > 0 {
			return strings.Join(lines, "\n")
		}
		lines = append(lines, line)
	}
	if err := scanner.Err(); err != nil {
		t.Fatal(err)
	}
	t.Fatal("SSE 未收到完整事件")
	return ""
}

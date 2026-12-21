package httpapi

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"net/http/httptest"
	"os"
	"strconv"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"tapams/server/internal/identity"
)

func TestWorkstation(t *testing.T) {
	if os.Getenv("P04_E2E") != "1" {
		t.Skip("仅用于隔离工作站联调库")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	pool := func(name string) *pgxpool.Pool {
		if os.Getenv(name) == "" {
			t.Fatal("缺少隔离连接")
		}
		v, err := pgxpool.New(ctx, os.Getenv(name))
		if err != nil {
			t.Fatal(err)
		}
		return v
	}
	seed := pool("P04_SEED_URL")
	defer seed.Close()
	api := pool("P04_API_URL")
	defer api.Close()
	org, member, user := uuid.New(), uuid.New(), uuid.New()
	seedOrganization(t, ctx, seed, org, member, user, "station")
	defer cleanupTaskOrganization(t, context.Background(), seed, org, user)
	pub, key, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("TAPAMS_WORKSTATION_PUBLIC_KEY", base64.RawURLEncoding.EncodeToString(pub))
	t.Setenv("TAPAMS_WORKSTATION_ORG", org.String())
	t.Setenv("TAPAMS_WORKSTATION_MEMBER", member.String())
	t.Setenv("TAPAMS_WORKSTATION_CODE", orgCodeE2E(org))
	service := identity.NewLegacy(api, identity.Key{1})
	if err := service.ConfigureWorkstation(); err != nil {
		t.Fatal(err)
	}
	router := Router(func(context.Context) error { return nil }, service)
	post := func(path string, body map[string]string, want int) []byte {
		t.Helper()
		data, _ := json.Marshal(body)
		req := httptest.NewRequest("POST", "/api/v1/"+path, bytes.NewReader(data))
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		if w.Code != want {
			t.Fatalf("期望 %d 得到 %d", want, w.Code)
		}
		return w.Body.Bytes()
	}
	proof := func(k ed25519.PrivateKey, at time.Time) map[string]string {
		nonce, ts := uuid.NewString(), strconv.FormatInt(at.Unix(), 10)
		signature := ed25519.Sign(k, []byte("tapams.station.v1\n"+nonce+"\n"+ts+"\n1"))
		return map[string]string{"client_version": "1", "timestamp": ts, "nonce": nonce, "signature": base64.RawURLEncoding.EncodeToString(signature)}
	}
	const path = "workstation/session"
	post("sessions", nil, 404)
	_, other, _ := ed25519.GenerateKey(nil)
	post(path, proof(other, time.Now()), 401)
	post(path, proof(key, time.Now().Add(-5*time.Minute)), 401)
	body := proof(key, time.Now())
	var result identity.Session
	if json.Unmarshal(post(path, body, 201), &result) != nil || result.Account.Org != org || result.Access == "" {
		t.Fatal("自动连接归属错误")
	}
	post(path, body, 401)
	var next identity.Session
	if json.Unmarshal(post(path, proof(key, time.Now()), 201), &next) != nil || next.Account.Device != result.Account.Device {
		t.Fatal("重启后设备不一致")
	}
}

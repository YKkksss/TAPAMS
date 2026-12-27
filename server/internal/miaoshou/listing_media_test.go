package miaoshou

import (
	"context"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

type fakeSpace struct {
	count                         atomic.Int32
	denied, unknown, expired, bad bool
}

func (s *fakeSpace) Authorized(context.Context, MediaKey) bool { return !s.denied }
func (s *fakeSpace) TemporarySource(context.Context, MediaKey) (string, error) {
	return "https://source.invalid/tmp", nil
}
func (s *fakeSpace) Visible(context.Context, MediaKey, PictureReceipt) bool { return !s.expired }
func (s *fakeSpace) Accepts(r PictureResult) bool                           { return r.Result == "ok" && r.Code == "0" }
func (s *fakeSpace) Transfer(_ context.Context, r PictureRequest) (PictureResult, error) {
	s.count.Add(1)
	if s.unknown || r.URL != "https://source.invalid/tmp" || r.Scene != "product" {
		return PictureResult{}, context.DeadlineExceeded
	}
	result := PictureResult{"ok", "0", PictureReceipt{1, "https://test.invalid/p", 1000, 1000}}
	if s.bad {
		result.Data.Width = 0
	}
	return result, nil
}
func TestPrepareMedia(t *testing.T) {
	var m MediaPreparation
	fake := &fakeSpace{}
	key := MediaKey{"o", "a", "s", "asset", "1", "main", 1000, 1000}
	check := func(want bool) {
		_, err := m.Prepare(context.Background(), fake, key)
		if (err == nil) != want {
			t.Error(err)
		}
	}
	var w sync.WaitGroup
	for i := 0; i < 100; i++ {
		w.Add(1)
		go func() { defer w.Done(); check(true) }()
	}
	w.Wait()
	fake.denied = true
	check(false)
	fake.denied = false
	fake.expired = true
	check(false)
	fake.expired = false
	check(true)
	if fake.count.Load() != 1 {
		t.Fatal("并发请求重复写入")
	}
	key.Revision = "2"
	check(true)
	key.Scope = "s2"
	fake.unknown = true
	check(false)
	fake.unknown = false
	check(false)
	key.Account = "b"
	fake.bad = true
	check(false)
	if fake.count.Load() != 4 {
		t.Fatal("未知结果被自动重试")
	}
}
func TestFinalNotes(t *testing.T) {
	p := PictureReceipt{1, "https://test.invalid/p", 1000, 1000}
	p.Path += strings.Repeat("a", 255-len(p.Path))
	check := func(description string, n int, want bool) {
		details := make([]PictureReceipt, n)
		for i := range details {
			details[i] = p
		}
		html, err := ListingNotes(description, "", details, []PictureReceipt{p}, &p)
		if (err == nil) != want || strings.Contains(html, "<script>") {
			t.Fatal(err)
		}
	}
	check("<script>", 30, true)
	check("a", 31, false)
	check(strings.Repeat("ก", 9993), 0, true)
	check(strings.Repeat("ก", 9994), 0, false)
	p.Path += "b"
	check("a", 0, false)
}
func TestCertificateScope(t *testing.T) {
	now := time.Now()
	f := CertificationFile{"o", "s", "c", "id", "PDF", "https://test.invalid/f", now.Add(time.Hour)}
	if !f.Applicable("o", "s", "c", now) || f.Applicable("o", "s", "other", now) || f.Applicable("o", "s", "c", f.Expiration) || f.Applicable("other", "s", "c", now) {
		t.Fatal("认证范围错误")
	}
	f.Type = "EXE"
	if f.Applicable("o", "s", "c", now) {
		t.Fatal("不支持的材料类型")
	}
}

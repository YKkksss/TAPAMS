package creative

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/base64"
	"errors"
	"image"
	"image/png"
	"io"
	"net/http"
	"net/http/httptrace"
	"net/netip"
	"strings"
	"testing"

	"tapams/server/internal/db"
)

type studioTransport func(*http.Request) (*http.Response, error)

func (f studioTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }
func studioResponse(code int, body string) *http.Response {
	return &http.Response{StatusCode: code, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(body))}
}
func TestSuanzhouConnection(t *testing.T) {
	defer func() { noRedirect.Transport = nil }()
	for _, connected := range []bool{false, true} {
		calls := 0
		noRedirect.Transport = studioTransport(func(r *http.Request) (*http.Response, error) {
			calls++
			tr := httptrace.ContextClientTrace(r.Context())
			if connected {
				tr.GotConn(httptrace.GotConnInfo{})
			} else {
				tr.TLSHandshakeDone(tls.ConnectionState{}, io.ErrUnexpectedEOF)
			}
			return nil, errors.New("private")
		})
		p := Suanzhou{Key: "dummy"}
		_, err := p.generate(context.Background(), Settings{}, "", nil)
		if err == nil || calls != 1 || p.Submitted != connected || strings.Contains(p.reason, "private") || !connected && !strings.Contains(p.reason, "TLS") {
			t.Fatal(p.reason, calls)
		}
	}
}
func TestSuanzhouReceipt(t *testing.T) {
	orig := downloads.Transport
	defer func() { noRedirect.Transport = nil; downloads.Transport = orig }()
	s := Settings{Width: 2, Height: 2}
	var buf bytes.Buffer
	if err := png.Encode(&buf, image.NewRGBA(image.Rect(0, 0, 2, 2))); err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	posts, gets := 0, 0
	noRedirect.Transport = studioTransport(func(r *http.Request) (*http.Response, error) {
		if r.Method == "POST" {
			posts++
			resp := studioResponse(202, "")
			resp.Header.Set("Location", "/v1/jobs/sample")
			return resp, nil
		}
		gets++
		if r.Method != "GET" || r.URL.Path != "/v1/jobs/sample" {
			t.Fatal("错误回查")
		}
		return studioResponse(200, `{"data":[{"url":"https://cdn.example.com/test"}]}`), nil
	})
	downloads.Transport = studioTransport(func(r *http.Request) (*http.Response, error) {
		if r.Method != "GET" || r.Header.Get("Authorization") != "" {
			t.Fatal("图片下载不允许携带密钥")
		}
		return studioResponse(200, buf.String()), nil
	})
	p := Suanzhou{Key: "dummy", receipts: []receipt{{}}}
	if _, err := p.generate(ctx, s, "", nil); err == nil || !p.again {
		t.Fatal("应等待回查")
	}
	if out, err := p.recheck(ctx, s, 1); err != nil || len(out) != 1 || posts != 1 || gets != 1 {
		t.Fatal(err, posts, gets)
	}
	if _, err := p.recheck(ctx, s, 2); err == nil || gets != 1 {
		t.Fatal("双面缺失不能拼组")
	}
	inline := studioResponse(200, `{"data":[{"b64_json":"`+base64.StdEncoding.EncodeToString(buf.Bytes())+`"}]}`)
	if _, err := p.response(ctx, s, inline, &receipt{}, true); err != nil {
		t.Fatal(err)
	}
	if statusAddress("https://other.example/v1/task") != "" || publicIP(netip.MustParseAddr("127.0.0.1")) || publicIP(netip.MustParseAddr("192.168.1.1")) {
		t.Fatal("不可回查非可信地址")
	}
}
func TestSuanzhouRejected(t *testing.T) {
	defer func() { noRedirect.Transport = nil }()
	noRedirect.Transport = studioTransport(func(*http.Request) (*http.Response, error) { return studioResponse(401, "private"), nil })
	p := Suanzhou{Key: "dummy"}
	if _, err := p.Render(context.Background(), Settings{}, db.CreativeInput{}, nil); err == nil {
		t.Fatal("无效参数")
	}
	if _, err := p.generate(context.Background(), Settings{}, "", nil); err == nil || p.Submitted || !strings.Contains(p.reason, "401") {
		t.Fatal("拒绝应可辨识")
	}
}

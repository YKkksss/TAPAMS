package creative

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/png"
	"mime/multipart"
	"net"
	"net/http"
	"net/http/httptrace"
	"strings"
	"sync/atomic"
	"time"

	"tapams/server/internal/db"
)

type Suanzhou struct {
	Key            string
	BaseURL        string
	ResponseFormat string
	Submitted      bool
	reason         string
	requestID      string
	receipts       []receipt
	save           func([]receipt)
	Seal           func(map[string]string) ([]byte, string, error)
	Open           func([]byte) (map[string]string, error)
	again          bool
}

var noRedirect = &http.Client{Timeout: 8 * time.Minute, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
var errProvider = errors.New("算舟响应未通过校验")
const defaultImageBaseURL = "https://api.suanzhou.vip/v1"

// 只提交一次。仅在没有取得连接时，才能断定请求未送达。
func (p *Suanzhou) generate(ctx context.Context, s Settings, prompt string, refs []image.Image) (image.Image, error) {
	fields := map[string]string{"model": s.Model, "quality": "auto", "size": fmt.Sprintf("%dx%d", s.Width, s.Height), "prompt": prompt}
	if strings.EqualFold(strings.TrimSpace(p.ResponseFormat), "b64_json") {
		fields["response_format"] = "b64_json"
	}
	var body bytes.Buffer
	endpoint, ctype := "/images/generations", "application/json"
	if len(refs) == 0 {
		if err := json.NewEncoder(&body).Encode(fields); err != nil {
			return nil, err
		}
	} else {
		form := multipart.NewWriter(&body)
		endpoint, ctype = "/images/edits", form.FormDataContentType()
		for k, v := range fields {
			if err := form.WriteField(k, v); err != nil {
				return nil, err
			}
		}
		for i, ref := range refs {
			part, err := form.CreateFormFile("image[]", fmt.Sprintf("ref-%d.png", i))
			if err != nil {
				return nil, err
			}
			if err = png.Encode(part, ref); err != nil {
				return nil, err
			}
		}
		if err := form.Close(); err != nil {
			return nil, err
		}
	}
	base := strings.TrimRight(strings.TrimSpace(p.BaseURL), "/")
	if base == "" {
		base = defaultImageBaseURL
	}
	req, err := http.NewRequestWithContext(ctx, "POST", base+endpoint, &body)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", ctype)
	req.Header.Set("Authorization", "Bearer "+p.Key)
	var connected, handshakeFailed atomic.Bool
	trace := &httptrace.ClientTrace{
		GotConn:          func(httptrace.GotConnInfo) { connected.Store(true) },
		TLSHandshakeDone: func(_ tls.ConnectionState, err error) { handshakeFailed.Store(err != nil) },
	}
	resp, err := noRedirect.Do(req.WithContext(httptrace.WithClientTrace(ctx, trace)))
	if err != nil {
		var dns *net.DNSError
		switch {
		case connected.Load():
			p.Submitted = true
			p.reason = "发送后连接中断或等待算舟响应超时，无法确认是否受理"
		case handshakeFailed.Load():
			p.reason = "算舟 TLS 握手失败，本次请求未发送"
		case errors.As(err, &dns):
			p.reason = "算舟域名解析失败，本次请求未发送"
		default:
			p.reason = "无法连接算舟，本次请求未发送"
		}
		return nil, errProvider
	}
	defer resp.Body.Close()
	p.requestID = safeID(resp.Header.Get("X-Request-Id"), p.Key)
	if msg := rejected[resp.StatusCode]; msg != "" {
		p.reason = fmt.Sprintf("算舟拒绝请求（HTTP %d）：%s", resp.StatusCode, msg)
		return nil, errProvider
	}
	p.Submitted = true
	// generate 也会被契约测试和回查恢复路径直接调用；没有经过 Render
	// 预先登记回执时，仍需为本次已受理请求保留一个回执槽位。
	if len(p.receipts) == 0 {
		p.receipts = append(p.receipts, receipt{})
	}
	return p.response(ctx, s, resp, &p.receipts[len(p.receipts)-1], true)
}
func (p *Suanzhou) Render(ctx context.Context, s Settings, in db.CreativeInput, refs []image.Image) ([]image.Image, error) {
	if p.Key == "" || s.Model == "simulation" || !s.valid() {
		return nil, Invalid
	}
	out := []image.Image{}
	for i := 0; i < max(1, len(refs)); i++ {
		prompt := fmt.Sprintf("创作独立服装印花图案，不要衣服、模特、样机、边框或水印。第%d款，风格：%s。参考强度：%d%%。主题：%s。避免：%s。", in.Slot, s.Style, s.Strength, s.Prompt, s.Negative)
		if s.Transparent {
			prompt += "背景必须完全透明，输出透明 PNG。"
		}
		inputs := refs
		if len(refs) == 2 {
			if i == 0 {
				prompt += "两张参考图依次为正背面，只输出全新正面图案。"
			} else {
				inputs = []image.Image{refs[1], out[0]}
				prompt += "第一张为原背面，第二张为新正面。只输出同主题、同色系的配套背面图案。"
			}
		} else if len(refs) == 1 {
			prompt += "根据参考图的核心元素重新创作，变化构图和细节。"
		}
		p.receipts = append(p.receipts, receipt{})
		img, err := p.generate(ctx, s, prompt, inputs)
		// 双面先拿到正面再构造背面。不能在回查路径中补发背面。
		if len(refs) == 2 && i == 0 && err != nil && p.again {
			img, err = p.waitFront(ctx, s)
		}
		if err != nil {
			return nil, err
		}
		p.reason = ""
		p.again = false
		out = append(out, img)
	}
	return out, nil
}

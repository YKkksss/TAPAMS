package creative

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"image"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"regexp"
	"strings"
	"time"

	"tapams/server/internal/db"
)

var rejected = map[int]string{
	400: "请检查模型和参数", 401: "请检查 API 密钥", 402: "请检查账户额度", 403: "请检查模型授权或账户限制",
	404: "接口或模型不可用", 413: "参考图过大", 422: "生成参数不符合要求", 429: "限流或额度不足",
}
var idPattern = regexp.MustCompile("^[a-zA-Z0-9_-]{4,96}$")

func safeID(id, key string) string {
	if !idPattern.MatchString(id) || strings.HasPrefix(strings.ToLower(id), "sk-") || strings.Contains(id, key) {
		return ""
	}
	return id
}

// 只使用本次响应明确返回的地址。请求号只供对账，不据此拼接查询接口。
type receipt struct {
	Status string
	Image  string
}

func (r receipt) valid() bool { return r.Status != "" || r.Image != "" }

func statusAddress(raw string) string {
	if strings.HasPrefix(raw, "/v1/") {
		raw = "https://api.suanzhou.vip" + raw
	}
	u, err := url.Parse(raw)
	if err != nil || len(raw) > 4096 || u.Scheme != "https" || u.Host != "api.suanzhou.vip" || u.User != nil || !strings.HasPrefix(u.Path, "/v1/") || strings.Contains(u.Path, "..") || u.Fragment != "" {
		return ""
	}
	return raw
}

func imageAddress(raw string) bool {
	u, err := url.Parse(raw)
	return err == nil && len(raw) <= 8192 && u.Scheme == "https" && u.Hostname() != "" && u.User == nil && (u.Port() == "" || u.Port() == "443") && u.Fragment == ""
}

func publicIP(ip netip.Addr) bool {
	ip = ip.Unmap()
	if !ip.Is4() || !ip.IsGlobalUnicast() || ip.IsPrivate() {
		return false
	}
	for _, block := range []string{"0.0.0.0/8", "100.64.0.0/10", "192.0.0.0/24", "192.0.2.0/24", "192.88.99.0/24", "198.18.0.0/15", "198.51.100.0/24", "203.0.113.0/24", "240.0.0.0/4"} {
		if netip.MustParsePrefix(block).Contains(ip) {
			return false
		}
	}
	return true
}

// 不使用系统代理、不跟随跳转、不附带算舟凭据；连接固定到已核验的公网地址。
var downloads = &http.Client{Timeout: 30 * time.Second, CheckRedirect: noRedirect.CheckRedirect, Transport: &http.Transport{
	DisableKeepAlives: true, DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
		host, port, err := net.SplitHostPort(addr)
		if err != nil || port != "443" {
			return nil, errProvider
		}
		ips, err := net.DefaultResolver.LookupNetIP(ctx, "ip4", host)
		if err != nil {
			return nil, errProvider
		}
		for _, ip := range ips {
			if publicIP(ip) {
				return (&net.Dialer{Timeout: 8 * time.Second}).DialContext(ctx, "tcp4", net.JoinHostPort(ip.String(), port))
			}
		}
		return nil, errProvider
	},
}}

func (p *Suanzhou) fail(reason string, again bool) (image.Image, error) {
	p.reason, p.again = reason, again
	return nil, errProvider
}

func (p *Suanzhou) decode(b []byte, s Settings) (image.Image, error) {
	cfg, _, err := image.DecodeConfig(bytes.NewReader(b))
	if err != nil || cfg.Width <= 0 || cfg.Height <= 0 || cfg.Width > 32000000/cfg.Height {
		return p.fail("返回图片格式或尺寸无效", false)
	}
	img, _, err := image.Decode(bytes.NewReader(b))
	if err != nil {
		return p.fail("返回图片格式暂不支持或已损坏", false)
	}
	p.reason, p.again = "", false
	return img, nil
}

func (p *Suanzhou) download(ctx context.Context, s Settings, raw string) (image.Image, error) {
	if !imageAddress(raw) {
		return p.fail("图片地址未通过安全校验", false)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, raw, nil)
	if err != nil {
		return p.fail("图片地址无效", false)
	}
	resp, err := downloads.Do(req)
	if err != nil {
		return p.fail("结果图片下载连接失败", true)
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return p.fail(fmt.Sprintf("图片下载失败（HTTP %d）", resp.StatusCode), resp.StatusCode >= 500 || resp.StatusCode == 429)
	}
	b, err := io.ReadAll(io.LimitReader(resp.Body, 32<<20+1))
	if err != nil {
		return p.fail("图片下载中断", true)
	}
	if len(b) > 32<<20 {
		return p.fail("图片超过 32 MiB", false)
	}
	return p.decode(b, s)
}

func (p *Suanzhou) response(ctx context.Context, s Settings, resp *http.Response, r *receipt, initial bool) (image.Image, error) {
	if resp.StatusCode != 200 && resp.StatusCode != 202 {
		return p.fail(fmt.Sprintf("算舟响应异常（HTTP %d）", resp.StatusCode), !initial && (resp.StatusCode >= 500 || resp.StatusCode == 429))
	}
	var data struct {
		Model, Status string
		StatusURL     string `json:"status_url"`
		TaskID        string `json:"task_id"`
		Data          []struct {
			Image string `json:"b64_json"`
			URL   string
		}
	}
	if resp.StatusCode == 202 {
		if status := statusAddress(resp.Header.Get("Location")); status != "" {
			r.Status = status
			if initial && p.save != nil {
				p.save(p.receipts)
			}
		}
	}
	err := json.NewDecoder(io.LimitReader(resp.Body, 48<<20)).Decode(&data)
	if err != nil && !(resp.StatusCode == 202 && err == io.EOF && r.valid()) {
		return p.fail("算舟响应不完整或格式异常", r.valid())
	}
	if p.requestID == "" {
		p.requestID = safeID(data.TaskID, p.Key)
	}
	if data.Model != "" && data.Model != s.Model && !strings.HasPrefix(data.Model, s.Model+"-") {
		return p.fail("算舟返回模型与任务不符", false)
	}
	if status := statusAddress(data.StatusURL); status != "" {
		r.Status = status
	}
	switch strings.ToLower(data.Status) {
	case "failed", "error", "cancelled", "canceled":
		return p.fail("算舟返回任务失败或取消，请核对账单", false)
	}
	if len(data.Data) == 1 {
		item := data.Data[0]
		if imageAddress(item.URL) {
			r.Image = item.URL
		}
		if r.valid() && p.save != nil {
			p.save(p.receipts)
		}
		if item.Image != "" {
			if b, e := base64.StdEncoding.DecodeString(item.Image); e == nil {
				return p.decode(b, s)
			}
		}
		if r.Image != "" {
			return p.download(ctx, s, r.Image)
		}
	}
	if len(data.Data) == 0 && r.Status != "" {
		if p.save != nil && data.StatusURL != "" {
			p.save(p.receipts)
		}
		return p.fail("算舟暂未返回图片", true)
	}
	return p.fail("算舟未返回可用的图片或查询地址", false)
}

func (p *Suanzhou) lookup(ctx context.Context, s Settings, r *receipt) (image.Image, error) {
	if r.Status == "" {
		return p.download(ctx, s, r.Image)
	}
	if statusAddress(r.Status) == "" || p.Key == "" {
		return p.fail("回查地址或凭据不可用", false)
	}
	ctx, cancel := context.WithTimeout(ctx, 40*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, r.Status, nil)
	if err != nil {
		return p.fail("回查地址无效", false)
	}
	req.Header.Set("Authorization", "Bearer "+p.Key)
	resp, err := noRedirect.Do(req)
	if err != nil {
		return p.fail("连接算舟回查失败", true)
	}
	defer resp.Body.Close()
	return p.response(ctx, s, resp, r, false)
}

func (p *Suanzhou) waitFront(ctx context.Context, s Settings) (image.Image, error) {
	for i := 0; i < 6 && p.again; i++ {
		select {
		case <-ctx.Done():
			return nil, errProvider
		case <-time.After(5 * time.Second):
		}
		if img, err := p.lookup(ctx, s, &p.receipts[0]); err == nil {
			return img, nil
		}
	}
	return nil, errProvider
}

// 与 Render 完全隔离，回查最多读取原有的每面结果一次。
func (p *Suanzhou) recheck(ctx context.Context, s Settings, faces int) ([]image.Image, error) {
	p.Submitted = true
	if !completeReceipts(p.receipts, faces) {
		p.reason = "缺少完整回查凭据"
		return nil, errProvider
	}
	out := make([]image.Image, faces)
	for i := range p.receipts {
		img, err := p.lookup(ctx, s, &p.receipts[i])
		if err != nil {
			return nil, err
		}
		out[i] = img
	}
	return out, nil
}
func completeReceipts(items []receipt, faces int) bool {
	if len(items) != faces || faces < 1 {
		return false
	}
	for _, r := range items {
		if !r.valid() {
			return false
		}
	}
	return true
}

// 将回执与组织、步骤绑定；数据库和任务列表不存明文下载链接。
func (p *Suanzhou) freeze(w db.CreativeWork, items []receipt) bool {
	if p.Seal == nil || !completeReceipts(items, max(1, len(w.Input.Faces))) {
		return false
	}
	raw, err := json.Marshal(items)
	if err != nil {
		return false
	}
	blob, _, err := p.Seal(map[string]string{"org": w.Org.String(), "step": w.Step.String(), "receipts": string(raw)})
	if err != nil {
		return false
	}
	w.Probe.Cipher, w.Probe.RequestID = blob, p.requestID
	return true
}
func (p *Suanzhou) restore(w db.CreativeWork) bool {
	p.reason = "回查凭据不可用，请核对算舟使用记录"
	if p.Open == nil {
		return false
	}
	data, err := p.Open(w.Probe.Cipher)
	if err != nil || data["org"] != w.Org.String() || data["step"] != w.Step.String() {
		return false
	}
	if json.Unmarshal([]byte(data["receipts"]), &p.receipts) != nil {
		return false
	}
	p.reason = ""
	return true
}

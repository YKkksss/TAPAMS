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
var ErrProviderCredential = errors.New("AI 生图凭据不可用")
var ErrInvalidSettings = errors.New("创作参数无效")
const defaultImageBaseURL = "https://api.suanzhou.vip/v1"

// DefaultExtractionPrompt 与 DefaultVariationPrompt 是新组织尚未保存配置时的安全默认值。
// 保存到组织配置后，创建任务会使用用户配置的版本。
const DefaultExtractionPrompt = `从输入的服装商品图片中，完整提取所有可见的服装印花、图案、文字和装饰图形，输出仅包含印花本身的透明 PNG。保留印花的完整边缘、细线、文字、颜色、纹理、渐变、镂空和原始比例，尽可能保留原始分辨率与清晰度。移除衣服面料、褶皱、缝线、阴影、反光、模特、人体、背景和任何不属于印花的内容。不得重绘、补全、改色、简化、裁切、变形或生成任何新图案；如果印花有多个彼此分离的区域，全部保留在同一张透明图中。只返回抠出的原始印花，不要返回衣服效果图、商品图、说明文字、边框或水印。`
const DefaultVariationPrompt = `基于参考印花进行高质量创意裂变，保留主题识别度、核心元素和适合服装印花的清晰轮廓；允许改变构图、配色、细节和装饰，但不得生成衣服、模特、样机、背景、边框或水印。输出独立、完整、适合印刷的透明 PNG 印花。`

func DefaultExtractionPromptForSettings() string { return DefaultExtractionPrompt }
func DefaultVariationPromptForSettings() string  { return DefaultVariationPrompt }

// ExtractionPrompt 保留旧调用方的兼容名称。
const ExtractionPrompt = DefaultExtractionPrompt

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
			// 算舟图片编辑接口的官方字段名是 image（单数）。
			// 正反面成套裂变会分别提交单张参考图，不能使用 image[]。
			part, err := form.CreateFormFile("image", fmt.Sprintf("ref-%d.png", i))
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
	if strings.TrimSpace(p.Key) == "" {
		return nil, ErrProviderCredential
	}
	if !s.valid() {
		return nil, ErrInvalidSettings
	}
	if s.Mode == "extract" {
		return p.renderExtraction(ctx, s, refs)
	}
	out := []image.Image{}
	for i := 0; i < max(1, len(refs)); i++ {
			prompt := fmt.Sprintf("%s 创作独立服装印花图案。第%d款，风格：%s。参考强度：%d%%。主题：%s。避免：%s。", strings.TrimSpace(s.SystemPrompt), in.Slot, s.Style, s.Strength, s.Prompt, s.Negative)
		if s.Transparent {
			prompt += "背景必须完全透明，输出透明 PNG。"
		}
		inputs := refs
		if len(refs) == 2 {
			if i == 0 {
				// 算舟兼容层对一次编辑请求的多张参考图支持不一致。
				// 成套裂变仍由同一个 pair 步骤管理，但每一面单独提交自己的
				// 原始参考图，避免把两张图作为 image[] 发送后被判定为参数无效。
				inputs = []image.Image{refs[0]}
				prompt += "这是同一套正反面印花中的正面。仅输出全新正面图案；后续背面会作为同一套系单独生成，请保持主题、色彩和艺术风格一致。"
			} else {
				inputs = []image.Image{refs[1]}
				prompt += "这是同一套正反面印花中的背面。仅输出全新背面图案，并与正面保持同主题、同色系和同一艺术风格；不要输出正面或衣服效果图。"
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

// renderExtraction 是独立的 AI 抠图请求路径。它复用 generate 的认证、图片上传、
// 回执和错误处理，但不会改变自由生图/单张裂变/批量裂变的提示词与参数逻辑。
func (p *Suanzhou) renderExtraction(ctx context.Context, s Settings, refs []image.Image) ([]image.Image, error) {
	if len(refs) != 1 {
		return nil, ErrInvalidSettings
	}
	p.receipts = append(p.receipts, receipt{})
	img, err := p.generate(ctx, s, strings.TrimSpace(s.Prompt)+" 背景必须完全透明，输出透明 PNG。", refs)
	if err != nil {
		return nil, err
	}
	p.reason = ""
	p.again = false
	return []image.Image{img}, nil
}

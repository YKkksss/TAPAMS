package creative

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/png"
	"io"
	"mime/multipart"
	"net/http"
	"strings"
	"time"

	"tapams/server/internal/db"
)

type Suanzhou struct {
	Key       string
	Submitted bool
}

var noRedirect = &http.Client{Timeout: 8 * time.Minute, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
var errProvider = errors.New("算舟响应未通过校验")

// 只提交一次；用户不能覆盖服务地址。要求内联返回，避免按供应商返回的任意地址发请求。
func (p *Suanzhou) generate(ctx context.Context, s Settings, prompt string, refs []image.Image) (image.Image, error) {
	fields := map[string]string{"model": s.Model, "quality": "auto", "size": fmt.Sprintf("%dx%d", s.Width, s.Height), "prompt": prompt, "response_format": "b64_json"}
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
	req, err := http.NewRequestWithContext(ctx, "POST", "https://api.suanzhou.vip/v1"+endpoint, &body)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", ctype)
	req.Header.Set("Authorization", "Bearer "+p.Key)
	p.Submitted = true
	resp, err := noRedirect.Do(req)
	if err != nil {
		return nil, errProvider
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return nil, errProvider
	}
	var data struct {
		Model string
		Data  []struct {
			Image string `json:"b64_json"`
		}
	}
	if json.NewDecoder(io.LimitReader(resp.Body, 48<<20)).Decode(&data) != nil || len(data.Data) != 1 || data.Model != "" && data.Model != s.Model && !strings.HasPrefix(data.Model, s.Model+"-") {
		return nil, errProvider
	}
	b, err := base64.StdEncoding.DecodeString(data.Data[0].Image)
	if err != nil {
		return nil, errProvider
	}
	cfg, _, err := image.DecodeConfig(bytes.NewReader(b))
	if err != nil || cfg.Width != s.Width || cfg.Height != s.Height {
		return nil, errProvider
	}
	img, _, err := image.Decode(bytes.NewReader(b))
	return img, err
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
		img, err := p.generate(ctx, s, prompt, inputs)
		if err != nil {
			return nil, err
		}
		out = append(out, img)
	}
	return out, nil
}

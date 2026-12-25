// Package suanzhou 提供算舟 OpenAI 兼容接口的通用聊天调用。
// 图片只接受服务端已经拿到的 Data URL，不接受任意外部 URL，避免服务端请求伪造和凭据泄露。
package suanzhou

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

const DefaultBaseURL = "https://api.suanzhou.vip/v1"

var (
	ErrUnavailable = errors.New("算舟通用 AI 暂不可用")
	ErrInvalid     = errors.New("算舟通用 AI 参数无效")
)

type Client struct {
	Key     string
	BaseURL string
	Model   string
	HTTP    *http.Client
}

type ChatRequest struct {
	Prompt       string
	ImageDataURL string
	MaxTokens    int
	Temperature  float64
}

type ChatResult struct {
	ID           string         `json:"id"`
	Content      string         `json:"content"`
	FinishReason string         `json:"finish_reason,omitempty"`
	Usage        map[string]any `json:"usage,omitempty"`
}

func (c Client) Chat(ctx context.Context, input ChatRequest) (ChatResult, error) {
	if strings.TrimSpace(c.Key) == "" || strings.TrimSpace(input.Prompt) == "" {
		return ChatResult{}, ErrInvalid
	}
	if len([]rune(input.Prompt)) > 12000 || len(input.ImageDataURL) > 18*1024*1024 {
		return ChatResult{}, ErrInvalid
	}
	if input.MaxTokens <= 0 {
		input.MaxTokens = 1200
	}
	if input.MaxTokens > 4000 {
		return ChatResult{}, ErrInvalid
	}
	if input.Temperature < 0 || input.Temperature > 2 {
		return ChatResult{}, ErrInvalid
	}
	if input.ImageDataURL != "" && !validImageDataURL(input.ImageDataURL) {
		return ChatResult{}, ErrInvalid
	}
	baseURL := strings.TrimRight(strings.TrimSpace(c.BaseURL), "/")
	if baseURL == "" {
		baseURL = DefaultBaseURL
	}
	model := strings.TrimSpace(c.Model)
	if model == "" {
		model = "gpt-6.1-sol"
	}
	content := []map[string]any{{"type": "text", "text": input.Prompt}}
	if input.ImageDataURL != "" {
		content = append(content, map[string]any{"type": "image_url", "image_url": map[string]string{"url": input.ImageDataURL}})
	}
	body, err := json.Marshal(map[string]any{
		"model": model,
		"messages": []map[string]any{{"role": "user", "content": content}},
		"temperature": input.Temperature,
		"max_tokens": input.MaxTokens,
		"stream": false,
	})
	if err != nil {
		return ChatResult{}, ErrUnavailable
	}
	client := c.HTTP
	if client == nil {
		client = &http.Client{Timeout: 2 * time.Minute, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, baseURL+"/chat/completions", bytes.NewReader(body))
	if err != nil {
		return ChatResult{}, ErrUnavailable
	}
	req.Header.Set("Authorization", "Bearer "+c.Key)
	req.Header.Set("Content-Type", "application/json")
	resp, err := client.Do(req)
	if err != nil {
		return ChatResult{}, ErrUnavailable
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
	if err != nil {
		return ChatResult{}, ErrUnavailable
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		var failure struct{ Error struct{ Message string `json:"message"` } `json:"error"` }
		_ = json.Unmarshal(raw, &failure)
		if strings.TrimSpace(failure.Error.Message) != "" {
			return ChatResult{}, fmt.Errorf("算舟通用 AI HTTP %d: %s", resp.StatusCode, failure.Error.Message)
		}
		return ChatResult{}, fmt.Errorf("算舟通用 AI HTTP %d", resp.StatusCode)
	}
	var decoded struct {
		ID      string `json:"id"`
		Choices []struct {
			FinishReason string `json:"finish_reason"`
			Message      struct {
				Content json.RawMessage `json:"content"`
			} `json:"message"`
		} `json:"choices"`
		Usage map[string]any `json:"usage"`
	}
	if err := json.Unmarshal(raw, &decoded); err != nil || len(decoded.Choices) == 0 {
		return ChatResult{}, ErrUnavailable
	}
	contentText, err := decodeContent(decoded.Choices[0].Message.Content)
	if err != nil || strings.TrimSpace(contentText) == "" {
		return ChatResult{}, ErrUnavailable
	}
	return ChatResult{ID: decoded.ID, Content: contentText, FinishReason: decoded.Choices[0].FinishReason, Usage: decoded.Usage}, nil
}

func decodeContent(raw json.RawMessage) (string, error) {
	var text string
	if json.Unmarshal(raw, &text) == nil {
		return text, nil
	}
	var parts []struct {
		Text    string `json:"text"`
		Content string `json:"content"`
	}
	if json.Unmarshal(raw, &parts) != nil {
		return "", ErrUnavailable
	}
	values := make([]string, 0, len(parts))
	for _, part := range parts {
		if part.Text != "" {
			values = append(values, part.Text)
		} else if part.Content != "" {
			values = append(values, part.Content)
		}
	}
	return strings.Join(values, "\n"), nil
}

func validImageDataURL(value string) bool {
	value = strings.TrimSpace(value)
	comma := strings.IndexByte(value, ',')
	if comma <= 0 || !strings.HasPrefix(value, "data:image/") || !strings.Contains(value[:comma], ";base64") {
		return false
	}
	header := value[:comma]
	if header != "data:image/png;base64" && header != "data:image/jpeg;base64" && header != "data:image/webp;base64" {
		return false
	}
	data, err := base64.StdEncoding.DecodeString(value[comma+1:])
	return err == nil && len(data) > 0 && len(data) <= 12*1024*1024
}

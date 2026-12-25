package suanzhou

import (
	"context"
	"encoding/base64"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestChatSupportsTextAndImageContent(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/chat/completions" || r.Header.Get("Authorization") != "Bearer test-key" {
			t.Fatalf("请求路径或鉴权错误: %s %s", r.Method, r.URL.Path)
		}
		body, _ := io.ReadAll(r.Body)
		text := string(body)
		if !strings.Contains(text, `请分析图片`) || !strings.Contains(text, `data:image/png;base64`) {
			t.Fatalf("请求未包含文本和图片内容: %s", text)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"id":"resp_test","choices":[{"finish_reason":"stop","message":{"content":"识别完成"}}],"usage":{"total_tokens":3}}`))
	}))
	defer server.Close()
	client := Client{Key: "test-key", BaseURL: server.URL + "/v1", Model: "test-model", HTTP: server.Client()}
	encoded := base64.StdEncoding.EncodeToString([]byte("png-bytes"))
	result, err := client.Chat(context.Background(), ChatRequest{Prompt: "请分析图片", ImageDataURL: "data:image/png;base64," + encoded})
	if err != nil || result.Content != "识别完成" || result.ID != "resp_test" {
		t.Fatalf("响应解析失败: result=%+v err=%v", result, err)
	}
}

func TestChatRejectsUnsupportedImageDataURL(t *testing.T) {
	client := Client{Key: "test-key", BaseURL: "https://example.invalid/v1"}
	_, err := client.Chat(context.Background(), ChatRequest{Prompt: "测试", ImageDataURL: "https://example.com/image.png"})
	if err != ErrInvalid {
		t.Fatalf("应拒绝外部图片 URL，得到: %v", err)
	}
}

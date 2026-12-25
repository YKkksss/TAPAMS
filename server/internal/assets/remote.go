package assets

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"net/url"
	"strings"

	"github.com/google/uuid"
)

// SaveRemoteImage 下载第三方图片并写入对象存储，返回内部对象键。
// 外部 URL 不会直接写入业务记录，避免防盗链、过期地址和来源泄漏影响前端。
func (s *Service) saveRemoteImage(ctx context.Context, org uuid.UUID, sourceURL string) (string, error) {
	if s == nil || s.store == nil || org == uuid.Nil {
		return "", ErrUnavailable
	}
	parsed, err := url.Parse(strings.TrimSpace(sourceURL))
	if err != nil || parsed.Scheme != "https" || parsed.Host == "" {
		return "", ErrInput
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, parsed.String(), nil)
	if err != nil {
		return "", err
	}
	request.Header.Set("Accept", "image/avif,image/webp,image/jpeg,image/png,image/*;q=0.8")
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		return "", err
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return "", fmt.Errorf("远程图片返回 HTTP %d", response.StatusCode)
	}
	data, err := io.ReadAll(io.LimitReader(response.Body, s.store.MaxObjectBytes()+1))
	if err != nil {
		return "", err
	}
	if len(data) == 0 || int64(len(data)) > s.store.MaxObjectBytes() {
		return "", errors.New("远程图片大小无效")
	}
	contentType := strings.TrimSpace(response.Header.Get("Content-Type"))
	if parsedType, _, parseErr := mime.ParseMediaType(contentType); parseErr == nil {
		contentType = parsedType
	}
	if !strings.HasPrefix(contentType, "image/") {
		return "", errors.New("远程响应不是图片")
	}
	hash := sha256.Sum256([]byte(sourceURL))
	key := fmt.Sprintf("org/%s/temu-images/%s", org.String(), hex.EncodeToString(hash[:]))
	if err := s.store.Put(ctx, key, contentType, data); err != nil {
		return "", err
	}
	return key, nil
}

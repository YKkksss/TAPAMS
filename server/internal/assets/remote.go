package assets

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"image"
	"image/png"
	"io"
	"mime"
	"net/http"
	"net/url"
	"strings"

	_ "github.com/gen2brain/avif"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	_ "golang.org/x/image/bmp"
	_ "golang.org/x/image/tiff"
	_ "golang.org/x/image/webp"
	_ "image/gif"
	_ "image/jpeg"

	"tapams/server/internal/db"
	"tapams/server/internal/identity"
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
	// Temu 的 kwcdn 缩略图常带有 format/avif 变换。AVIF 在当前无 CGO 的
	// Go Worker 中无法解码，去掉变换参数后请求原图，优先拿 JPEG/WebP。
	requestURL := normalizeRemoteImageURL(parsed)
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, requestURL, nil)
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
	data, contentType, err = normalizeImageBytes(data, contentType)
	if err != nil {
		return "", err
	}
	hash := sha256.Sum256([]byte(requestURL))
	key := fmt.Sprintf("org/%s/temu-images/%s", org.String(), hex.EncodeToString(hash[:]))
	if err := s.store.Put(ctx, key, contentType, data); err != nil {
		return "", err
	}
	return key, nil
}

// MaterializeRemoteImage 下载并登记一个可复用的图片资产。
// 资产 ID 和对象键由组织与规范化地址稳定生成，重复打开同一商品图片时不会重复下载。
func (s *Service) MaterializeRemoteImage(ctx context.Context, sc *identity.Scope, sourceURL string) (Asset, error) {
	if s == nil || s.store == nil || sc == nil || sc.OrganizationID() == uuid.Nil {
		return Asset{}, ErrUnavailable
	}
	parsed, err := url.Parse(strings.TrimSpace(sourceURL))
	if err != nil || parsed.Scheme != "https" || parsed.Host == "" {
		return Asset{}, ErrInput
	}
	requestURL := normalizeRemoteImageURL(parsed)
	keyHash := sha256.Sum256([]byte(requestURL))
	objectKey := fmt.Sprintf("org/%s/source-images/%s", sc.OrganizationID(), hex.EncodeToString(keyHash[:]))
	if existing, getErr := sc.Queries().GetAssetObject(ctx, db.GetAssetObjectParams{OrgID: pgtype.UUID{Bytes: sc.OrganizationID(), Valid: true}, ID: pgtype.UUID{Bytes: uuid.NewSHA1(uuid.NameSpaceURL, []byte(sc.OrganizationID().String()+":"+objectKey)), Valid: true}}); getErr == nil && existing.State == "ready" {
		return FromObjectRow(existing), nil
	} else if getErr != nil && !errors.Is(getErr, pgx.ErrNoRows) {
		return Asset{}, getErr
	}
	requestURL, data, contentType, err := s.downloadRemoteImage(ctx, sourceURL)
	if err != nil {
		return Asset{}, err
	}
	// downloadRemoteImage 会再次规范化地址，确保对象键与实际请求保持一致。
	if requestURL == "" {
		return Asset{}, ErrInput
	}
	return s.materializeBytes(ctx, sc, objectKey, data, contentType)
}

// MaterializeObject 将已经存在于对象存储中的历史图片登记为资产，避免再次经过外部 CDN。
func (s *Service) MaterializeObject(ctx context.Context, sc *identity.Scope, objectKey string) (Asset, error) {
	if s == nil || s.store == nil || sc == nil || sc.OrganizationID() == uuid.Nil {
		return Asset{}, ErrUnavailable
	}
	prefix := "org/" + sc.OrganizationID().String() + "/"
	if !strings.HasPrefix(objectKey, prefix) || strings.ContainsAny(objectKey, "\r\n") {
		return Asset{}, ErrInput
	}
	object, err := s.store.Open(ctx, objectKey)
	if err != nil {
		return Asset{}, err
	}
	data, readErr := io.ReadAll(io.LimitReader(object.Body, s.store.MaxObjectBytes()+1))
	_ = object.Body.Close()
	if readErr != nil || len(data) == 0 || int64(len(data)) > s.store.MaxObjectBytes() {
		return Asset{}, ErrIntegrity
	}
	return s.materializeBytes(ctx, sc, objectKey, data, http.DetectContentType(data))
}

func (s *Service) downloadRemoteImage(ctx context.Context, sourceURL string) (string, []byte, string, error) {
	parsed, err := url.Parse(strings.TrimSpace(sourceURL))
	if err != nil || parsed.Scheme != "https" || parsed.Host == "" {
		return "", nil, "", ErrInput
	}
	requestURL := normalizeRemoteImageURL(parsed)
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, requestURL, nil)
	if err != nil {
		return "", nil, "", err
	}
	request.Header.Set("Accept", "image/avif,image/webp,image/jpeg,image/png,image/*;q=0.8")
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		return "", nil, "", err
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return "", nil, "", fmt.Errorf("远程图片返回 HTTP %d", response.StatusCode)
	}
	data, err := io.ReadAll(io.LimitReader(response.Body, s.store.MaxObjectBytes()+1))
	if err != nil {
		return "", nil, "", err
	}
	if len(data) == 0 || int64(len(data)) > s.store.MaxObjectBytes() {
		return "", nil, "", errors.New("远程图片大小无效")
	}
	actual := http.DetectContentType(data)
	if !strings.HasPrefix(actual, "image/") {
		contentType := strings.TrimSpace(response.Header.Get("Content-Type"))
		if parsedType, _, parseErr := mime.ParseMediaType(contentType); parseErr == nil {
			actual = parsedType
		}
	}
	return requestURL, data, actual, nil
}

func (s *Service) materializeBytes(ctx context.Context, sc *identity.Scope, objectKey string, data []byte, contentType string) (Asset, error) {
	if len(data) == 0 || int64(len(data)) > s.store.MaxObjectBytes() {
		return Asset{}, ErrInvalidImage
	}
	var err error
	data, contentType, err = normalizeImageBytes(data, contentType)
	if err != nil || int64(len(data)) > s.store.MaxObjectBytes() {
		return Asset{}, ErrInvalidImage
	}
	digest := sha256.Sum256(data)
	org := sc.OrganizationID()
	assetID := uuid.NewSHA1(uuid.NameSpaceURL, []byte(org.String()+":"+objectKey))
	existing, err := sc.Queries().GetAssetObject(ctx, db.GetAssetObjectParams{OrgID: pgtype.UUID{Bytes: org, Valid: true}, ID: pgtype.UUID{Bytes: assetID, Valid: true}})
	if err == nil {
		if existing.State == "ready" {
			return FromObjectRow(existing), nil
		}
		if existing.ObjectKey != objectKey {
			return Asset{}, ErrConflict
		}
		// 旧版本在格式核验失败后可能留下 pending 记录，记录中的哈希、
		// MIME 和大小对应原始 WebP/AVIF。重试时删除旧元数据并重新登记，
		// 否则 CompleteAsset 会把已经转成 PNG 的对象误判为完整性错误。
		if existing.State == "pending" && (existing.SizeBytes.Int64 != int64(len(data)) || existing.MimeType.String != contentType || !equalBytes(existing.Sha256, digest[:])) {
			if deleteErr := sc.Queries().DeletePendingAsset(ctx, db.DeletePendingAssetParams{OrgID: pgtype.UUID{Bytes: org, Valid: true}, ID: pgtype.UUID{Bytes: assetID, Valid: true}}); deleteErr != nil {
				return Asset{}, deleteErr
			}
			err = pgx.ErrNoRows
		}
	} else if !errors.Is(err, pgx.ErrNoRows) {
		return Asset{}, err
	}
	if err != nil {
		_, createErr := sc.Queries().CreateAsset(ctx, db.CreateAssetParams{
			ID: pgtype.UUID{Bytes: assetID, Valid: true}, OrgID: pgtype.UUID{Bytes: org, Valid: true},
			Kind: "source", Bucket: s.store.Bucket(), ObjectKey: objectKey, Sha256: digest[:],
			MimeType: pgtype.Text{String: contentType, Valid: true}, SizeBytes: pgtype.Int8{Int64: int64(len(data)), Valid: true},
		})
		if createErr != nil {
			// 并发请求可能已经登记同一个确定性资产，重新读取即可复用。
			row, getErr := sc.Queries().GetAssetObject(ctx, db.GetAssetObjectParams{OrgID: pgtype.UUID{Bytes: org, Valid: true}, ID: pgtype.UUID{Bytes: assetID, Valid: true}})
			if getErr == nil && row.State == "ready" {
				return FromObjectRow(row), nil
			}
			return Asset{}, createErr
		}
	}
	if err := s.store.Put(ctx, objectKey, contentType, data); err != nil {
		_ = sc.Queries().DeletePendingAsset(ctx, db.DeletePendingAssetParams{OrgID: pgtype.UUID{Bytes: org, Valid: true}, ID: pgtype.UUID{Bytes: assetID, Valid: true}})
		return Asset{}, err
	}
	return s.Complete(ctx, sc, assetID)
}

// normalizeImageBytes 验证远程图片并将 WebP、AVIF、GIF、BMP、TIFF 等格式
// 统一转为 PNG。这样对象存储中的商品图片只有浏览器稳定支持的格式，避免
// 前端重复请求同一个无法解码的源图。
func normalizeImageBytes(data []byte, contentType string) ([]byte, string, error) {
	if len(data) == 0 {
		return nil, "", ErrInvalidImage
	}
	cfg, format, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || format == "" || cfg.Width <= 0 || cfg.Height <= 0 || cfg.Width > 32000000/cfg.Height {
		return nil, "", ErrInvalidImage
	}
	if format == "png" {
		return data, "image/png", nil
	}
	if format == "jpeg" {
		return data, "image/jpeg", nil
	}
	decoded, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		return nil, "", ErrInvalidImage
	}
	var out bytes.Buffer
	if err := png.Encode(&out, decoded); err != nil {
		return nil, "", ErrInvalidImage
	}
	if out.Len() == 0 {
		return nil, "", ErrInvalidImage
	}
	return out.Bytes(), "image/png", nil
}

func normalizeRemoteImageURL(parsed *url.URL) string {
	copyURL := *parsed
	host := strings.ToLower(copyURL.Hostname())
	if host == "img.kwcdn.com" || strings.HasSuffix(host, ".kwcdn.com") {
		copyURL.RawQuery = ""
		copyURL.ForceQuery = false
	}
	return copyURL.String()
}

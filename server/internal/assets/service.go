// Package assets 提供私有文件的元数据、预签名地址和完整性核验。
package assets

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"mime"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"tapams/server/internal/db"
	"tapams/server/internal/identity"
	"tapams/server/internal/storage"
)

var (
	ErrInput       = errors.New("文件参数无效")
	ErrNotFound    = errors.New("文件不存在")
	ErrConflict    = errors.New("文件请求幂等键冲突")
	ErrNotReady    = errors.New("文件尚未完成核验")
	ErrIntegrity   = errors.New("文件完整性核验失败")
	ErrUnsupportedFormat = errors.New("图片格式不支持")
	ErrInvalidImage = errors.New("图片文件损坏或无法解码")
	ErrImageDimensions = errors.New("图片尺寸无效或像素数超限")
	ErrUnavailable = errors.New("对象存储不可用")
)

type Service struct{ store *storage.Store }

func New(store *storage.Store) *Service { return &Service{store: store} }

// SaveRemoteImage 下载并保存第三方图片，返回内部对象键。
func (s *Service) SaveRemoteImage(ctx context.Context, org uuid.UUID, sourceURL string) (string, error) {
	return s.saveRemoteImage(ctx, org, sourceURL)
}

// SignedURL 为内部对象键生成短时下载地址。
func (s *Service) SignedURL(ctx context.Context, key string) (string, error) {
	if s == nil || s.store == nil || strings.TrimSpace(key) == "" { return "", ErrUnavailable }
	value, _, err := s.store.GetURL(ctx, key)
	return value, err
}

type UploadRequest struct {
	Kind      string `json:"kind"`
	MimeType  string `json:"mime_type"`
	SizeBytes int64  `json:"size_bytes"`
	SHA256    string `json:"sha256"`
}

type Asset struct {
	ID         uuid.UUID  `json:"id"`
	Kind       string     `json:"kind"`
	State      string     `json:"state"`
	MimeType   string     `json:"mime_type,omitempty"`
	SHA256     string     `json:"sha256,omitempty"`
	SizeBytes  int64      `json:"size_bytes,omitempty"`
	WidthPx    int32      `json:"width_px,omitempty"`
	HeightPx   int32      `json:"height_px,omitempty"`
	VerifiedAt *time.Time `json:"verified_at,omitempty"`
}

type UploadResponse struct {
	AssetID   uuid.UUID         `json:"asset_id"`
	Method    string            `json:"method"`
	UploadURL string            `json:"upload_url"`
	Headers   map[string]string `json:"headers"`
	ExpiresAt time.Time         `json:"expires_at"`
}

func (s *Service) Upload(ctx context.Context, sc *identity.Scope, req UploadRequest, requestKey string) (UploadResponse, error) {
	if err := validateUpload(req); err != nil {
		return UploadResponse{}, err
	}
	if s.store == nil {
		return UploadResponse{}, ErrUnavailable
	}
	hash, _ := json.Marshal(req)
	digest := sha256.Sum256(hash)
	org := sc.OrganizationID()
	key := strings.TrimSpace(requestKey)
	if len(key) < 8 || len(key) > 128 || strings.ContainsAny(key, "\r\n\x00") {
		return UploadResponse{}, ErrInput
	}
	request, err := sc.Queries().GetAssetRequest(ctx, db.GetAssetRequestParams{OrgID: toPGUUID(org), Operation: "asset.upload", RequestKey: key})
	if err == nil {
		if !equalBytes(request.RequestHash, digest[:]) {
			return UploadResponse{}, ErrConflict
		}
		return s.uploadResponse(ctx, sc, uuid.UUID(request.AssetID.Bytes))
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return UploadResponse{}, err
	}
	id := uuid.New()
	objectKey := fmt.Sprintf("org/%s/assets/%s", org, id)
	created, err := sc.Queries().CreateAsset(ctx, db.CreateAssetParams{
		ID: toPGUUID(id), OrgID: toPGUUID(org), Kind: req.Kind, Bucket: s.store.Bucket(), ObjectKey: objectKey,
		Sha256: decodeSHA(req.SHA256), MimeType: pgtype.Text{String: req.MimeType, Valid: true}, SizeBytes: pgtype.Int8{Int64: req.SizeBytes, Valid: true},
	})
	if err != nil {
		return UploadResponse{}, err
	}
	reserved, err := sc.Queries().ReserveAssetRequest(ctx, db.ReserveAssetRequestParams{
		ID: toPGUUID(uuid.New()), OrgID: toPGUUID(org), Operation: "asset.upload", RequestKey: key, RequestHash: digest[:], AssetID: created.ID,
	})
	if err != nil {
		if !errors.Is(err, pgx.ErrNoRows) {
			return UploadResponse{}, err
		}
		request, getErr := sc.Queries().GetAssetRequest(ctx, db.GetAssetRequestParams{OrgID: toPGUUID(org), Operation: "asset.upload", RequestKey: key})
		if deleteErr := sc.Queries().DeletePendingAsset(ctx, db.DeletePendingAssetParams{OrgID: toPGUUID(org), ID: created.ID}); deleteErr != nil {
			return UploadResponse{}, deleteErr
		}
		if getErr != nil || !equalBytes(request.RequestHash, digest[:]) {
			return UploadResponse{}, ErrConflict
		}
		reserved = request.AssetID
	}
	return s.uploadResponse(ctx, sc, uuid.UUID(reserved.Bytes))
}

// FindReadyByRequest 按幂等键和请求参数摘要查找已完成核验的资产。
// 重复提取同一张商品图片或裁剪面板时，复用已就绪的对象，避免触发 Upload 的幂等冲突。
func (s *Service) FindReadyByRequest(ctx context.Context, sc *identity.Scope, req UploadRequest, requestKey string) (Asset, bool, error) {
	if err := validateUpload(req); err != nil {
		return Asset{}, false, err
	}
	if s.store == nil {
		return Asset{}, false, ErrUnavailable
	}
	hash, _ := json.Marshal(req)
	digest := sha256.Sum256(hash)
	org := sc.OrganizationID()
	key := strings.TrimSpace(requestKey)
	if len(key) < 8 || len(key) > 128 || strings.ContainsAny(key, "\r\n\x00") {
		return Asset{}, false, ErrInput
	}
	request, err := sc.Queries().GetAssetRequest(ctx, db.GetAssetRequestParams{OrgID: toPGUUID(org), Operation: "asset.upload", RequestKey: key})
	if errors.Is(err, pgx.ErrNoRows) {
		return Asset{}, false, nil
	}
	if err != nil {
		return Asset{}, false, err
	}
	if !equalBytes(request.RequestHash, digest[:]) {
		return Asset{}, false, ErrConflict
	}
	row, err := sc.Queries().GetAssetObject(ctx, db.GetAssetObjectParams{OrgID: toPGUUID(org), ID: request.AssetID})
	if errors.Is(err, pgx.ErrNoRows) {
		return Asset{}, false, nil
	}
	if err != nil {
		return Asset{}, false, err
	}
	if row.State != "ready" {
		return Asset{}, false, nil
	}
	return FromObjectRow(row), true, nil
}

func (s *Service) uploadResponse(ctx context.Context, sc *identity.Scope, id uuid.UUID) (UploadResponse, error) {
	if id == uuid.Nil {
		return UploadResponse{}, ErrNotFound
	}
	row, err := sc.Queries().GetAsset(ctx, db.GetAssetParams{OrgID: toPGUUID(sc.OrganizationID()), ID: toPGUUID(id)})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return UploadResponse{}, ErrNotFound
		}
		return UploadResponse{}, err
	}
	if row.State != "pending" {
		return UploadResponse{}, ErrConflict
	}
	url, expires, err := s.store.PutURL(ctx, fmt.Sprintf("org/%s/assets/%s", sc.OrganizationID(), uuid.UUID(row.ID.Bytes)), row.MimeType.String, row.SizeBytes.Int64)
	if err != nil {
		return UploadResponse{}, err
	}
	return UploadResponse{AssetID: uuid.UUID(row.ID.Bytes), Method: "PUT", UploadURL: url, ExpiresAt: expires, Headers: map[string]string{"Content-Type": row.MimeType.String}}, nil
}

func (s *Service) Complete(ctx context.Context, sc *identity.Scope, id uuid.UUID) (Asset, error) {
	row, err := sc.Queries().GetAssetObject(ctx, db.GetAssetObjectParams{OrgID: toPGUUID(sc.OrganizationID()), ID: toPGUUID(id)})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return Asset{}, ErrNotFound
		}
		return Asset{}, err
	}
	if row.State == "ready" {
		return FromObjectRow(row), nil
	}
	if row.State != "pending" {
		return Asset{}, ErrConflict
	}
	object, err := s.store.Head(ctx, row.ObjectKey)
	if err != nil {
		return Asset{}, ErrIntegrity
	}
	if object.Size != row.SizeBytes.Int64 || object.Size <= 0 {
		return Asset{}, ErrIntegrity
	}
	if object.Size > s.store.MaxObjectBytes() {
		return Asset{}, ErrImageDimensions
	}
	out, err := s.store.Open(ctx, row.ObjectKey)
	if err != nil {
		return Asset{}, ErrIntegrity
	}
	data, readErr := io.ReadAll(io.LimitReader(out.Body, s.store.MaxObjectBytes()+1))
	_ = out.Body.Close()
	if readErr != nil || int64(len(data)) != object.Size || int64(len(data)) > s.store.MaxObjectBytes() {
		return Asset{}, ErrIntegrity
	}
	digest := sha256.Sum256(data)
	if !equalBytes(row.Sha256, digest[:]) {
		return Asset{}, ErrIntegrity
	}
	actual := http.DetectContentType(data)
	if row.MimeType.Valid && row.MimeType.String != "application/octet-stream" && actual != row.MimeType.String {
		return Asset{}, ErrUnsupportedFormat
	}
	var width, height pgtype.Int4
	if strings.HasPrefix(actual, "image/") {
		cfg, format, decodeErr := image.DecodeConfig(bytes.NewReader(data))
		if actual == "image/webp" && decodeErr != nil {
			webpWidth, webpHeight, ok := webpDimensions(data)
			if !ok {
				return Asset{}, ErrInvalidImage
			}
			cfg.Width, cfg.Height, format, decodeErr = webpWidth, webpHeight, "webp", nil
		}
		if decodeErr != nil || format == "" {
			return Asset{}, ErrInvalidImage
		}
		if cfg.Width <= 0 || cfg.Height <= 0 || cfg.Width > 32000000/cfg.Height {
			return Asset{}, ErrImageDimensions
		}
		width = pgtype.Int4{Int32: int32(cfg.Width), Valid: true}
		height = pgtype.Int4{Int32: int32(cfg.Height), Valid: true}
	}
	completed, err := sc.Queries().CompleteAsset(ctx, db.CompleteAssetParams{OrgID: toPGUUID(sc.OrganizationID()), ID: toPGUUID(id), MimeType: pgtype.Text{String: actual, Valid: true}, Sha256: digest[:], SizeBytes: pgtype.Int8{Int64: object.Size, Valid: true}, WidthPx: width, HeightPx: height, HasAlpha: pgtype.Bool{Valid: false}, RowVersion: row.RowVersion})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return Asset{}, ErrConflict
		}
		return Asset{}, err
	}
	// 发布图由合成器写入 JPEG JFIF 的英寸密度字段，不能采信客户端自报值。
	if (row.Kind == "main" || row.Kind == "detail" || row.Kind == "sku") && actual == "image/jpeg" && len(data) >= 20 && string(data[2:6]) == "\xff\xe0\x00\x10" && string(data[6:11]) == "JFIF\x00" && data[13] == 1 {
		x, y := int(data[14])*256+int(data[15]), int(data[16])*256+int(data[17])
		if x > 0 && y > 0 {
			if err = sc.Queries().RecordImageDensity(ctx, sc.OrganizationID(), id, x, y); err != nil {
				return Asset{}, err
			}
		}
	}
	if err := sc.Audit(ctx, "asset.complete", "asset", id, nil); err != nil {
		return Asset{}, err
	}
	return assetFromCompleted(completed), nil
}

// webpDimensions 读取 WebP 三种常见编码的宽高，不解码像素，避免服务端为上传校验引入额外运行时依赖。
func webpDimensions(data []byte) (int, int, bool) {
	if len(data) < 30 || string(data[:4]) != "RIFF" || string(data[8:12]) != "WEBP" {
		return 0, 0, false
	}
	chunk := string(data[12:16])
	switch chunk {
	case "VP8X":
		if len(data) < 30 {
			return 0, 0, false
		}
		width := 1 + (int(data[24]) | int(data[25])<<8 | int(data[26])<<16)
		height := 1 + (int(data[27]) | int(data[28])<<8 | int(data[29])<<16)
		return width, height, width > 0 && height > 0
	case "VP8L":
		if len(data) < 25 || data[20] != 0x2f {
			return 0, 0, false
		}
		width := 1 + (int(data[21]) | int(data[22]&0x3f)<<8)
		height := 1 + (int(data[22]>>6) | int(data[23])<<2 | int(data[24]&0x03)<<10)
		return width, height, width > 0 && height > 0
	case "VP8 ":
		if len(data) < 30 || data[23] != 0x9d || data[24] != 0x01 || data[25] != 0x2a {
			return 0, 0, false
		}
		width := int(data[26]) | int(data[27])<<8
		height := int(data[28]) | int(data[29])<<8
		return width & 0x3fff, height & 0x3fff, width > 0 && height > 0
	default:
		return 0, 0, false
	}
}

func (s *Service) Get(ctx context.Context, sc *identity.Scope, id uuid.UUID) (Asset, error) {
	row, err := sc.Queries().GetAsset(ctx, db.GetAssetParams{OrgID: toPGUUID(sc.OrganizationID()), ID: toPGUUID(id)})
	if errors.Is(err, pgx.ErrNoRows) {
		return Asset{}, ErrNotFound
	}
	if err != nil {
		return Asset{}, err
	}
	return assetFromRow(row), nil
}

func (s *Service) Download(ctx context.Context, sc *identity.Scope, id uuid.UUID) (string, time.Time, error) {
	row, err := sc.Queries().GetAssetObject(ctx, db.GetAssetObjectParams{OrgID: toPGUUID(sc.OrganizationID()), ID: toPGUUID(id)})
	if errors.Is(err, pgx.ErrNoRows) {
		return "", time.Time{}, ErrNotFound
	}
	if err != nil {
		return "", time.Time{}, err
	}
	if row.State != "ready" {
		return "", time.Time{}, ErrNotReady
	}
	url, expires, err := s.store.GetURL(ctx, row.ObjectKey)
	if err != nil {
		return "", time.Time{}, err
	}
	return url, expires, sc.Audit(ctx, "asset.download_ticket", "asset", id, nil)
}

func validateUpload(r UploadRequest) error {
	allowed := map[string]bool{"source": true, "print_art": true, "template": true, "main": true, "sku": true, "detail": true, "archive_template": true, "archive_export": true, "manual_evidence": true}
	if !allowed[r.Kind] || r.SizeBytes <= 0 || r.SizeBytes > 64*1024*1024 {
		return ErrInput
	}
	media, params, err := mime.ParseMediaType(r.MimeType)
	if err != nil || len(params) != 0 || media != r.MimeType || len(r.MimeType) > 128 {
		return ErrInput
	}
	if len(r.SHA256) != 64 {
		return ErrInput
	}
	if _, err := hex.DecodeString(r.SHA256); err != nil {
		return ErrInput
	}
	return nil
}

func decodeSHA(v string) []byte        { b, _ := hex.DecodeString(v); return b }
func equalBytes(a, b []byte) bool      { return len(a) == len(b) && string(a) == string(b) }
func toPGUUID(v uuid.UUID) pgtype.UUID { return pgtype.UUID{Bytes: v, Valid: v != uuid.Nil} }
func assetFromRow(v db.GetAssetRow) Asset {
	return Asset{ID: uuid.UUID(v.ID.Bytes), Kind: v.Kind, State: v.State, MimeType: v.MimeType.String, SHA256: hex.EncodeToString(v.Sha256), SizeBytes: v.SizeBytes.Int64, WidthPx: v.WidthPx.Int32, HeightPx: v.HeightPx.Int32}
}

// FromObjectRow 仅返回可公开给当前组织的资产元数据，不包含存储路径。
func FromObjectRow(v db.GetAssetObjectRow) Asset {
	return Asset{ID: uuid.UUID(v.ID.Bytes), Kind: v.Kind, State: v.State, MimeType: v.MimeType.String, SHA256: hex.EncodeToString(v.Sha256), SizeBytes: v.SizeBytes.Int64, WidthPx: v.WidthPx.Int32, HeightPx: v.HeightPx.Int32}
}
func assetFromCompleted(v db.CompleteAssetRow) Asset {
	return Asset{ID: uuid.UUID(v.ID.Bytes), Kind: v.Kind, State: v.State, MimeType: v.MimeType.String, SHA256: hex.EncodeToString(v.Sha256), SizeBytes: v.SizeBytes.Int64, WidthPx: v.WidthPx.Int32, HeightPx: v.HeightPx.Int32}
}

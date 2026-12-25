package httpapi

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"sort"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
	"tapams/server/internal/db"
	"tapams/server/internal/identity"
)

var errCredentialKey = errors.New("未配置 TAPAMS_CREDENTIAL_KEY")

// credentialVault 使用 AES-256-GCM 加密组织共享凭据。密钥只从服务端环境变量读取，永不返回客户端。
type credentialVault struct{ key []byte }

func newCredentialVault(raw string) (*credentialVault, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil, errCredentialKey
	}
	var key []byte
	if decoded, err := hex.DecodeString(raw); err == nil && len(decoded) == 32 {
		key = decoded
	} else if decoded, err := base64.StdEncoding.DecodeString(raw); err == nil && len(decoded) == 32 {
		key = decoded
	}
	if len(key) != 32 {
		return nil, errors.New("TAPAMS_CREDENTIAL_KEY 必须是 32 字节十六进制或 Base64 密钥")
	}
	return &credentialVault{key: key}, nil
}

func (v *credentialVault) seal(fields map[string]string) ([]byte, string, error) {
	block, err := aes.NewCipher(v.key)
	if err != nil {
		return nil, "", err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, "", err
	}
	nonce := make([]byte, gcm.NonceSize())
	if _, err := io.ReadFull(rand.Reader, nonce); err != nil {
		return nil, "", err
	}
	payload, err := json.Marshal(fields)
	if err != nil {
		return nil, "", err
	}
	sealed := append(nonce, gcm.Seal(nil, nonce, payload, nil)...)
	fingerprint := sha256.Sum256(payload)
	return sealed, hex.EncodeToString(fingerprint[:8]), nil
}

func (v *credentialVault) open(blob []byte) (map[string]string, error) {
	block, err := aes.NewCipher(v.key)
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil || len(blob) < gcm.NonceSize() {
		return nil, errors.New("凭据密文无效")
	}
	nonce, ciphertext := blob[:gcm.NonceSize()], blob[gcm.NonceSize():]
	payload, err := gcm.Open(nil, nonce, ciphertext, nil)
	if err != nil {
		return nil, errors.New("凭据密文无法解密")
	}
	var fields map[string]string
	if err := json.Unmarshal(payload, &fields); err != nil {
		return nil, errors.New("凭据内容无效")
	}
	return fields, nil
}

type integrationDefinition struct {
	Provider string   `json:"provider"`
	Label    string   `json:"label"`
	AuthMode string   `json:"auth_mode"`
	BaseURL  string   `json:"base_url,omitempty"`
	Fields   []string `json:"fields"`
	Required []string `json:"required"`
	Note     string   `json:"note"`
}

var integrationDefinitions = []integrationDefinition{
	{Provider: "echotik", Label: "EchoTik 选品数据", AuthMode: "basic", BaseURL: "https://open.echotik.live/api/v3", Fields: []string{"username", "password"}, Required: []string{"username", "password"}, Note: "官方 Basic Authentication；服务端按接口路径调用 /api/v3。"},
	{Provider: "image_generation", Label: "算舟 AI 生图", AuthMode: "api_key", Fields: []string{"api_key"}, Required: []string{"api_key"}, Note: "算舟专用图片 API Key，公司成员共享。仅明确提交真实模型任务时产生调用。"},
	{Provider: "suanzhou_general", Label: "算舟通用 AI 配置", AuthMode: "api_key", BaseURL: "https://api.suanzhou.vip/v1", Fields: []string{"api_key"}, Required: []string{"api_key"}, Note: "通用文本与视觉 AI，公司成员共享。支持纯文本、图片分析和图片+文字请求，密钥只在服务端使用。"},
	{Provider: "ip_detection", Label: "第三方 IP 侵权检测", AuthMode: "api_key", Fields: []string{"api_key"}, Required: []string{"api_key"}, Note: "供应商确定后由服务端适配器配置请求地址，前端只填写密钥。"},
	{Provider: "miaoshou", Label: "妙手 ERP", AuthMode: "app_secret", Fields: []string{"app_key", "app_secret"}, Required: []string{"app_key", "app_secret"}, Note: "妙手的 AppKey/AppSecret 由服务端适配器使用，前端不暴露签名细节。"},
}

func definition(provider string) (integrationDefinition, bool) {
	for _, item := range integrationDefinitions {
		if item.Provider == provider {
			return item, true
		}
	}
	return integrationDefinition{}, false
}

func maskCredential(value string) string {
	if value == "" {
		return ""
	}
	if len(value) <= 8 {
		return value[:2] + "......"
	}
	return value[:min(6, len(value))] + "......" + value[len(value)-3:]
}

type integrationFieldView struct {
	Key         string `json:"key"`
	Configured  bool   `json:"configured"`
	MaskedValue string `json:"masked_value,omitempty"`
	Secret      bool   `json:"secret"`
}

type integrationConfigView struct {
	integrationDefinition
	Configured bool                   `json:"configured"`
	State      string                 `json:"state"`
	UpdatedAt  string                 `json:"updated_at,omitempty"`
	FieldsView []integrationFieldView `json:"credential_fields"`
}

func registerIntegrationCredentials(r *gin.Engine, service *identity.Service) {
	group := r.Group("/api/v1/integrations")
	group.GET("/config", func(c *gin.Context) { handleIntegrationConfig(c, service, "get") })
	group.PUT("/config/:provider", func(c *gin.Context) { handleIntegrationConfig(c, service, "save") })
	group.DELETE("/config/:provider", func(c *gin.Context) { handleIntegrationConfig(c, service, "delete") })
}

func handleIntegrationConfig(c *gin.Context, service *identity.Service, action string) {
	ctx := c.Request.Context()
	raw, ok := strings.CutPrefix(c.GetHeader("Authorization"), "Bearer ")
	if !ok || strings.TrimSpace(raw) == "" {
		fail(c, http.StatusUnauthorized, "SESSION_EXPIRED", "请先登录或重新登录", "reauthenticate")
		return
	}
	vault, err := newCredentialVault(os.Getenv("TAPAMS_CREDENTIAL_KEY"))
	if err != nil {
		fail(c, http.StatusServiceUnavailable, "CREDENTIAL_STORE_UNAVAILABLE", "服务端凭据存储未配置", "contact_admin")
		return
	}
	op := "getIntegrationSettings"
	if action != "get" {
		op = "saveIntegrationSettings"
	}
	var output any
	err = service.Authorized(ctx, raw, c.Writer.Header().Get("X-Request-ID"), op, func(sc *identity.Scope) error {
		switch action {
		case "get":
			output, err = readIntegrationConfig(ctx, sc, vault)
		case "save":
			provider := c.Param("provider")
			output, err = saveIntegrationConfig(c, ctx, sc, vault, provider)
		case "delete":
			provider := c.Param("provider")
			def, exists := definition(provider)
			if !exists {
				return identity.ErrInput
			}
			err = sc.Queries().DeleteIntegrationCredential(ctx, pgUUID(sc.OrganizationID()), def.Provider)
			output = gin.H{"provider": def.Provider, "configured": false}
		}
		return err
	})
	if errors.Is(err, identity.ErrInput) {
		fail(c, 400, "INVALID_ARGUMENT", "请求参数无效", "correct")
		return
	}
	if errors.Is(err, identity.ErrDenied) {
		fail(c, 403, "FORBIDDEN", "没有操作权限", "contact_admin")
		return
	}
	if errors.Is(err, identity.ErrCredential) {
		fail(c, 401, "SESSION_EXPIRED", "请先登录或重新登录", "reauthenticate")
		return
	}
	if err != nil {
		fail(c, 503, "UPSTREAM_UNAVAILABLE", "凭据设置暂不可用", "wait")
		return
	}
	c.JSON(http.StatusOK, output)
}

func pgUUID(value uuid.UUID) pgtype.UUID { return pgtype.UUID{Bytes: value, Valid: value != uuid.Nil} }

func readIntegrationConfig(ctx context.Context, sc *identity.Scope, vault *credentialVault) ([]integrationConfigView, error) {
	rows, err := sc.Queries().ListIntegrationCredentials(ctx, pgUUID(sc.OrganizationID()))
	if err != nil {
		return nil, err
	}
	byProvider := make(map[string]db.IntegrationCredentialRow, len(rows))
	for _, row := range rows {
		byProvider[row.Provider] = row
	}
	result := make([]integrationConfigView, 0, len(integrationDefinitions))
	for _, def := range integrationDefinitions {
		row, exists := byProvider[def.Provider]
		view := integrationConfigView{integrationDefinition: def, State: "not_configured"}
		view.FieldsView = make([]integrationFieldView, 0, len(def.Fields))
		var fields map[string]string
		if exists && len(row.CredentialCiphertext) > 0 {
			fields, err = vault.open(row.CredentialCiphertext)
			if err != nil {
				return nil, err
			}
			view.Configured = true
			view.State = row.State
			if row.UpdatedAt.Valid {
				view.UpdatedAt = row.UpdatedAt.Time.UTC().Format("2006-01-02T15:04:05Z")
			}
		}
		for _, key := range def.Fields {
			value := fields[key]
			view.FieldsView = append(view.FieldsView, integrationFieldView{Key: key, Configured: value != "", MaskedValue: maskCredential(value), Secret: key != "username"})
		}
		result = append(result, view)
	}
	return result, nil
}

func saveIntegrationConfig(c *gin.Context, ctx context.Context, sc *identity.Scope, vault *credentialVault, provider string) (integrationConfigView, error) {
	def, exists := definition(provider)
	if !exists || c.Request.ContentLength > 64*1024 {
		return integrationConfigView{}, identity.ErrInput
	}
	var body struct {
		Fields map[string]string `json:"fields"`
	}
	decoder := json.NewDecoder(io.LimitReader(c.Request.Body, 64*1024))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&body); err != nil || body.Fields == nil {
		return integrationConfigView{}, identity.ErrInput
	}
	for key, value := range body.Fields {
		if !contains(def.Fields, key) || len(value) > 4096 || strings.ContainsAny(value, "\x00\r\n") {
			return integrationConfigView{}, identity.ErrInput
		}
		body.Fields[key] = strings.TrimSpace(value)
	}
	rows, err := sc.Queries().ListIntegrationCredentials(ctx, pgUUID(sc.OrganizationID()))
	if err != nil {
		return integrationConfigView{}, err
	}
	merged := make(map[string]string)
	for _, row := range rows {
		if row.Provider == provider && len(row.CredentialCiphertext) > 0 {
			merged, err = vault.open(row.CredentialCiphertext)
			if err != nil {
				return integrationConfigView{}, err
			}
		}
	}
	for key, value := range body.Fields {
		if value != "" {
			merged[key] = value
		}
	}
	for _, key := range def.Required {
		if strings.TrimSpace(merged[key]) == "" {
			return integrationConfigView{}, identity.ErrInput
		}
	}
	ciphertext, fingerprint, err := vault.seal(merged)
	if err != nil {
		return integrationConfigView{}, err
	}
	row, err := sc.Queries().UpsertIntegrationCredential(ctx, pgUUID(uuid.New()), pgUUID(sc.OrganizationID()), provider, "enc:"+fingerprint, ciphertext)
	if err != nil {
		return integrationConfigView{}, err
	}
	if err := sc.Audit(ctx, "saveIntegrationSettings", "integration", row.ID.Bytes, []byte(`{"provider":"`+provider+`"}`)); err != nil {
		return integrationConfigView{}, err
	}
	return configViewFromRow(def, row, vault)
}

func configViewFromRow(def integrationDefinition, row db.IntegrationCredentialRow, vault *credentialVault) (integrationConfigView, error) {
	fields, err := vault.open(row.CredentialCiphertext)
	if err != nil {
		return integrationConfigView{}, err
	}
	view := integrationConfigView{integrationDefinition: def, Configured: true, State: row.State}
	if row.UpdatedAt.Valid {
		view.UpdatedAt = row.UpdatedAt.Time.UTC().Format("2006-01-02T15:04:05Z")
	}
	for _, key := range def.Fields {
		value := fields[key]
		view.FieldsView = append(view.FieldsView, integrationFieldView{Key: key, Configured: value != "", MaskedValue: maskCredential(value), Secret: key != "username"})
	}
	return view, nil
}

func contains(values []string, target string) bool {
	for _, value := range values {
		if value == target {
			return true
		}
	}
	return false
}

func init() {
	// 保证定义顺序稳定，便于前端展示和审计对照。
	sort.SliceStable(integrationDefinitions, func(i, j int) bool { return integrationDefinitions[i].Provider < integrationDefinitions[j].Provider })
}

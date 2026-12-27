package httpapi

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"

	"tapams/server/internal/assets"
	"tapams/server/internal/creative"
	"tapams/server/internal/db"
	"tapams/server/internal/identity"
	"tapams/server/internal/sourcing"
)

var echoTikRegions = []string{"US", "ID", "TH", "PH", "MY", "VN", "GB", "MX", "SG", "SA", "BR", "ES", "DE", "FR", "JP", "IT", "IE", "GR", "BE", "CZ", "PL", "PT", "AT", "HU", "NL"}

type echoTikStrategyConfig struct {
	Regions                 []string `json:"regions"`
	Keywords                []string `json:"keywords"`
	Boards                  []string `json:"boards"`
	TargetCount             int      `json:"target_count"`
	MaxPages                int      `json:"max_pages"`
	SkipCollected           bool     `json:"skip_collected"`
	ExcludeTerms            []string `json:"exclude_terms"`
	NewDays                 int      `json:"new_days"`
	ScheduleEnabled         bool     `json:"schedule_enabled"`
	ScheduleIntervalMinutes int      `json:"schedule_interval_minutes"`
}

type echoTikStrategyInput struct {
	ID      string                `json:"id"`
	Name    string                `json:"name"`
	Config  echoTikStrategyConfig `json:"config"`
	Enabled bool                  `json:"enabled"`
}

type echoTikStrategyView struct {
	ID        string                `json:"id"`
	Name      string                `json:"name"`
	Config    echoTikStrategyConfig `json:"config"`
	Enabled   bool                  `json:"enabled"`
	UpdatedAt string                `json:"updated_at,omitempty"`
}

type echoTikRunInput struct {
	StrategyID string `json:"strategy_id"`
}

type echoTikRunView struct {
	ID           string `json:"id"`
	StrategyID   string `json:"strategy_id"`
	State        string `json:"state"`
	TotalCount   int32  `json:"total_count"`
	NewCount     int32  `json:"new_count"`
	SkippedCount int32  `json:"skipped_count"`
	FailedCount  int32  `json:"failed_count"`
	LastError    string `json:"last_error,omitempty"`
	CreatedAt    string `json:"created_at,omitempty"`
	StartedAt    string `json:"started_at,omitempty"`
	FinishedAt   string `json:"finished_at,omitempty"`
}

type echoTikItemView struct {
	ID                string          `json:"id"`
	ExternalProductID string          `json:"product_id"`
	ProductName       string          `json:"product_name"`
	Region            string          `json:"region"`
	CategoryKey       string          `json:"category_key"`
	Keyword           string          `json:"keyword"`
	Board             string          `json:"board"`
	RankNo            int32           `json:"rank_no,omitempty"`
	Status            string          `json:"status"`
	Payload           json.RawMessage `json:"payload"`
	Detail            json.RawMessage `json:"detail"`
	ImageURLs         []string        `json:"image_urls"`
	LastError         string          `json:"last_error,omitempty"`
	FirstSeenAt       string          `json:"first_seen_at,omitempty"`
	LastSeenAt        string          `json:"last_seen_at,omitempty"`
	CollectedAt       string          `json:"collected_at,omitempty"`
}

type echoTikCredentials struct{ Username, Password string }

type echoTikCandidate struct {
	ProductID   string         `json:"product_id"`
	ProductName string         `json:"product_name"`
	Region      string         `json:"region"`
	CategoryKey string         `json:"category_key"`
	Keyword     string         `json:"keyword"`
	Board       string         `json:"board"`
	Rank        int            `json:"rank_no"`
	Payload     map[string]any `json:"payload"`
}

func defaultEchoTikConfig() echoTikStrategyConfig {
	return echoTikStrategyConfig{Regions: []string{"global"}, Keywords: []string{"圆领卫衣", "连帽卫衣", "短袖", "儿童短袖"}, Boards: []string{"hot_sale", "hot_push", "new_candidate"}, TargetCount: 10, MaxPages: 10, SkipCollected: true, ExcludeTerms: []string{"solid color", "plain", "basic", "blank"}, NewDays: 90, ScheduleIntervalMinutes: 60}
}

func normalizeEchoTikConfig(in echoTikStrategyConfig) (echoTikStrategyConfig, error) {
	if len(in.Regions) == 0 {
		in.Regions = []string{"global"}
	}
	allowedRegions := map[string]bool{"global": true, "US": true, "ID": true, "TH": true, "PH": true, "MY": true, "VN": true, "GB": true, "MX": true, "SG": true, "SA": true, "BR": true, "ES": true, "DE": true, "FR": true, "JP": true, "IT": true, "IE": true, "GR": true, "BE": true, "CZ": true, "PL": true, "PT": true, "AT": true, "HU": true, "NL": true}
	regions := make([]string, 0, len(in.Regions))
	for _, region := range in.Regions {
		region = strings.TrimSpace(region)
		if region == "" || !allowedRegions[region] {
			return in, identity.ErrInput
		}
		if region == "global" {
			in.Regions = []string{"global"}
			break
		}
		if !slices.Contains(regions, region) {
			regions = append(regions, region)
		}
	}
	if len(in.Regions) > 1 {
		in.Regions = regions
	}
	// 采集记录按商品 ID 去重是选品流程的固定规则，不能被旧配置中的 false 关闭。
	// 即使用户没有重新保存策略，历史配置也会在本次运行时自动修正。
	in.SkipCollected = true
	if len(in.Keywords) == 0 || len(in.Keywords) > 20 || len(in.Boards) == 0 || len(in.Boards) > 3 {
		return in, identity.ErrInput
	}
	if in.TargetCount < 1 || in.TargetCount > 100 {
		return in, identity.ErrInput
	}
	if in.MaxPages < 1 || in.MaxPages > 100 {
		return in, identity.ErrInput
	}
	if in.NewDays < 1 || in.NewDays > 365 {
		in.NewDays = 90
	}
	if in.ScheduleIntervalMinutes == 0 {
		in.ScheduleIntervalMinutes = 60
	}
	if in.ScheduleIntervalMinutes < 5 || in.ScheduleIntervalMinutes > 1440 {
		return in, identity.ErrInput
	}
	allowed := map[string]bool{"hot_sale": true, "hot_push": true, "new_candidate": true}
	for i := range in.Boards {
		in.Boards[i] = strings.TrimSpace(in.Boards[i])
		if !allowed[in.Boards[i]] {
			return in, identity.ErrInput
		}
	}
	for i := range in.Keywords {
		in.Keywords[i] = strings.TrimSpace(in.Keywords[i])
		if in.Keywords[i] == "" {
			return in, identity.ErrInput
		}
	}
	return in, nil
}

func registerEchoTik(r *gin.Engine, service *identity.Service, assetServices ...*assets.Service) {
	var assetService *assets.Service
	if len(assetServices) > 0 {
		assetService = assetServices[0]
	}
	group := r.Group("/api/v1/echotik")
	group.GET("/strategies", echoTikHandler(service, "listStrategies"))
	group.POST("/strategies", echoTikHandler(service, "saveStrategy"))
	group.POST("/runs", echoTikHandler(service, "createRun", assetService))
	group.GET("/runs/:id", echoTikHandler(service, "getRun"))
	group.GET("/items", echoTikHandler(service, "listItems"))
	group.GET("/items/:id", echoTikHandler(service, "getItem"))
	if len(assetServices) > 0 && assetServices[0] != nil {
		group.POST("/extract-ai", echoTikExtractHandler(service, assetServices[0]))
	}
	group.POST("/link", echoTikLinkHandler(service, assetService))
}

type echoTikLinkInput struct {
	ShareURL string `json:"share_url"`
}

func echoTikLinkHandler(service *identity.Service, assetService *assets.Service) gin.HandlerFunc {
	return func(c *gin.Context) {
		ctx, cancel := context.WithTimeout(c.Request.Context(), 60*time.Second)
		defer cancel()
		raw, _ := strings.CutPrefix(c.GetHeader("Authorization"), "Bearer ")
		var in echoTikLinkInput
		if err := decodeLimitedJSON(c, &in, 16*1024); err != nil || !validTikTokShareURL(in.ShareURL) {
			fail(c, 400, "INVALID_ARGUMENT", "请输入有效的 TikTok 商品分享链接", "correct")
			return
		}
		var output echoTikItemView
		err := service.Authorized(ctx, raw, c.Writer.Header().Get("X-Request-ID"), "runEchoTikCollection", func(sc *identity.Scope) error {
			vault, err := newCredentialVault(os.Getenv("TAPAMS_CREDENTIAL_KEY"))
			if err != nil {
				return err
			}
			credentials, err := loadEchoTikCredentials(ctx, sc, vault)
			if err != nil {
				return err
			}
			output, err = collectEchoTikLink(ctx, service.Pool(), sc.OrganizationID(), credentials, assetService, strings.TrimSpace(in.ShareURL))
			return err
		})
		switch {
		case err == nil:
			c.JSON(http.StatusOK, output)
		case errors.Is(err, identity.ErrInput):
			fail(c, 400, "INVALID_ARGUMENT", "TikTok 链接或商品数据无效", "correct")
		case errors.Is(err, identity.ErrDenied):
			fail(c, 403, "FORBIDDEN", "没有同行链接采集权限", "contact_admin")
		case errors.Is(err, identity.ErrCredential):
			fail(c, 401, "SESSION_EXPIRED", "会话已过期", "refresh")
		default:
			// 记录具体阶段错误，但不记录商品链接、用户名或其他凭据，便于定位 EchoTik 的业务拒绝原因。
			slog.Error("EchoTik 同行链接采集失败",
				"request_id", c.Writer.Header().Get("X-Request-ID"),
				"error_type", fmt.Sprintf("%T", err),
				"error", err,
			)
			fail(c, 503, "UPSTREAM_UNAVAILABLE", echoTikLinkFailureMessage(err), "wait")
		}
	}
}

func echoTikLinkFailureMessage(err error) string {
	message := err.Error()
	switch {
	case strings.Contains(message, "商品链接解析失败"):
		return "EchoTik 无法识别此 TikTok 商品链接，请复制商品详情页链接后重试"
	case strings.Contains(message, "未返回商品详情"):
		return "EchoTik 暂未收录该商品，暂时无法采集详情"
	case strings.Contains(message, "图片"):
		return "商品详情已找到，但图片暂不可用，请稍后重试"
	default:
		return "TikTok 商品详情暂时无法采集，请稍后重试"
	}
}

func validTikTokShareURL(raw string) bool {
	parsed, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || parsed.Scheme != "https" || parsed.Host == "" {
		return false
	}
	host := strings.ToLower(parsed.Hostname())
	return host == "tiktok.com" || strings.HasSuffix(host, ".tiktok.com")
}

func collectEchoTikLink(ctx context.Context, pool *pgxpool.Pool, org uuid.UUID, credentials echoTikCredentials, assetService *assets.Service, shareURL string) (echoTikItemView, error) {
	productID, err := fetchEchoTikProductID(ctx, credentials, shareURL)
	if err != nil {
		return echoTikItemView{}, err
	}
	existing, err := findEchoTikItem(ctx, pool, org, productID)
	if err == nil && existing.Status == "success" {
		var existingImages []string
		_ = json.Unmarshal(existing.ImageURLs, &existingImages)
		if len(existingImages) > 0 {
			return echoTikItemViewFromRow(existing), nil
		}
	}
	detail, err := fetchEchoTikDetail(ctx, credentials, productID)
	if err != nil {
		return echoTikItemView{}, err
	}
	name, _ := detail["product_name"].(string)
	region, _ := detail["region"].(string)
	category := firstDetailString(detail, "category_l3_id", "category_l2_id", "category_id")
	payload := make(map[string]any, len(detail)+1)
	for key, value := range detail {
		payload[key] = value
	}
	payload["share_url"] = shareURL
	candidate := echoTikCandidate{ProductID: productID, ProductName: name, Region: region, CategoryKey: category, Keyword: "同行链接", Board: "link", Payload: payload}
	images, imageErr := downloadEchoTikCovers(ctx, credentials, assetService, org, extractEchoTikImages(detail))
	var lastError *string
	if imageErr != nil {
		lastError = ptrString("商品详情已采集，但图片暂不可用：" + imageErr.Error())
	}
	if err := saveEchoTikItem(ctx, pool, org, candidate, "success", detail, images, lastError); err != nil {
		return echoTikItemView{}, err
	}
	row, err := findEchoTikItem(ctx, pool, org, productID)
	if err != nil {
		return echoTikItemView{}, err
	}
	return echoTikItemViewFromRow(row), nil
}

func firstDetailString(detail map[string]any, keys ...string) string {
	for _, key := range keys {
		if value, ok := detail[key].(string); ok && strings.TrimSpace(value) != "" {
			return value
		}
	}
	return ""
}

func fetchEchoTikProductID(ctx context.Context, credentials echoTikCredentials, shareURL string) (string, error) {
	endpoint := "https://open.echotik.live/api/v3/realtime/extract_product_id?" + url.Values{"share_url": {shareURL}}.Encode()
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return "", err
	}
	request.SetBasicAuth(credentials.Username, credentials.Password)
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		return "", err
	}
	defer response.Body.Close()
	var body struct {
		Code    int    `json:"code"`
		Message string `json:"message"`
		Data    struct {
			ProductID string `json:"productId"`
		} `json:"data"`
	}
	if err := json.NewDecoder(response.Body).Decode(&body); err != nil {
		return "", err
	}
	if response.StatusCode >= 300 || body.Code != 0 || strings.TrimSpace(body.Data.ProductID) == "" {
		return "", fmt.Errorf("EchoTik 商品链接解析失败：%s", body.Message)
	}
	return strings.TrimSpace(body.Data.ProductID), nil
}

type echoTikExtractInput struct {
	Images         []echoTikExtractImage `json:"images"`
	AllowDuplicate bool                  `json:"allow_duplicate"`
}

type echoTikExtractImage struct {
	ItemID   string `json:"item_id"`
	ImageURL string `json:"image_url"`
}

func echoTikExtractHandler(service *identity.Service, assetService *assets.Service) gin.HandlerFunc {
	return func(c *gin.Context) {
		ctx, cancel := context.WithTimeout(c.Request.Context(), 3*time.Minute)
		defer cancel()
		raw, _ := strings.CutPrefix(c.GetHeader("Authorization"), "Bearer ")
		var in echoTikExtractInput
		if err := decodeLimitedJSON(c, &in, 128*1024); err != nil || len(in.Images) < 1 || len(in.Images) > 20 {
			fail(c, 400, "INVALID_ARGUMENT", "请选择 1～20 张商品图片", "correct")
			return
		}
		var output gin.H
		err := service.Authorized(ctx, raw, c.Writer.Header().Get("X-Request-ID"), "confirmSources", func(sc *identity.Scope) error {
			ids := make([]string, 0, len(in.Images))
			seen := map[string]bool{}
			for _, image := range in.Images {
				itemID, err := uuid.Parse(strings.TrimSpace(image.ItemID))
				if err != nil || itemID == uuid.Nil || strings.TrimSpace(image.ImageURL) == "" {
					return identity.ErrInput
				}
				key := itemID.String() + "\x00" + image.ImageURL
				if seen[key] {
					continue
				}
				seen[key] = true
				item, err := getEchoTikItem(ctx, sc, itemID.String())
				if err != nil {
					return err
				}
				if !containsString(item.ImageURLs, image.ImageURL) {
					return identity.ErrInput
				}
				id, err := createEchoTikExtraction(ctx, sc, assetService, item, image.ImageURL, in.AllowDuplicate)
				if err != nil {
					return err
				}
				ids = append(ids, id.String())
			}
			output = gin.H{"ids": ids, "submitted": len(ids)}
			return nil
		})
		switch {
		case err == nil:
			c.JSON(http.StatusOK, output)
		case errors.Is(err, identity.ErrInput):
			fail(c, 400, "INVALID_ARGUMENT", "商品图片无效或已失效，请刷新后重试", "correct")
		case errors.Is(err, identity.ErrDenied):
			fail(c, 403, "FORBIDDEN", "没有 AI 抠图权限", "contact_admin")
		case errors.Is(err, identity.ErrCredential):
			fail(c, 401, "SESSION_EXPIRED", "会话已过期", "refresh")
		case errors.Is(err, creative.ErrExtractionInProgress):
			fail(c, 409, "EXTRACTION_IN_PROGRESS", "当前商品已有抠图任务进行中，请等本次任务结束后再进行抠图操作。", "wait")
		case errors.Is(err, creative.ErrExtractionAlreadySucceeded):
			fail(c, 409, "EXTRACTION_ALREADY_SUCCEEDED", "当前商品已有成功抠取印花记录，是否再次进行抠取印花操作？", "confirm")
		case errors.Is(err, errExtractionNeedsReview):
			fail(c, 422, "EXTRACTION_NEEDS_REVIEW", "图片中的衣服展示区域或正反面无法可靠确认，请调整图片后重试。", "review")
		case errors.Is(err, errExtractionAnalysisFailed):
			fail(c, 502, "EXTRACTION_ANALYSIS_FAILED", "抠图前置图片分析失败，请稍后重试。", "retry")
		case errors.Is(err, errGeneralAINotConfigured):
			fail(c, 409, "GENERAL_AI_NOT_CONFIGURED", "请先在设置中配置算舟通用 AI 密钥。", "settings")
		default:
			slog.Error("EchoTik AI 抠图提交失败", "request_id", c.Writer.Header().Get("X-Request-ID"), "error_type", fmt.Sprintf("%T", err), "error", err.Error())
			fail(c, 503, "UPSTREAM_UNAVAILABLE", "AI 抠图任务暂时无法提交，请稍后重试", "wait")
		}
	}
}

func containsString(values []string, target string) bool {
	for _, value := range values {
		if value == target {
			return true
		}
	}
	return false
}

func createEchoTikExtraction(ctx context.Context, sc *identity.Scope, assetService *assets.Service, item echoTikItemView, imageURL string, allowDuplicate bool) (uuid.UUID, error) {
	source, err := uuid.Parse(item.ID)
	if err != nil || source == uuid.Nil {
		return uuid.Nil, identity.ErrInput
	}
	return createSourceExtraction(ctx, sc, assetService, source, item.ProductName, item.ExternalProductID, imageURL, allowDuplicate, func(parsed *url.URL) bool {
		return parsed.Host == "echosell-images.tos-ap-southeast-1.volces.com"
	})
}

// createSourceExtraction 将已校验的商品图片登记为素材并创建 AI 抠图任务。
// allowedHost 限制图片来源，避免把任意 URL 交给服务端下载。
func createSourceExtraction(ctx context.Context, sc *identity.Scope, assetService *assets.Service, source uuid.UUID, productName, productID, imageURL string, allowDuplicate bool, allowedHost func(*url.URL) bool) (uuid.UUID, error) {
	parsed, err := url.Parse(imageURL)
	if err != nil || parsed.Scheme != "https" || parsed.Host == "" || !allowedHost(parsed) {
		return uuid.Nil, identity.ErrInput
	}
	active, succeeded, err := sc.Queries().CreativeExtractionStatus(ctx, sc.OrganizationID(), productID)
	if err != nil {
		return uuid.Nil, err
	}
	if active {
		return uuid.Nil, creative.ErrExtractionInProgress
	}
	if succeeded && !allowDuplicate {
		return uuid.Nil, creative.ErrExtractionAlreadySucceeded
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, imageURL, nil)
	if err != nil {
		return uuid.Nil, err
	}
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		return uuid.Nil, err
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return uuid.Nil, fmt.Errorf("商品图片下载失败：HTTP %d", response.StatusCode)
	}
	data, err := io.ReadAll(io.LimitReader(response.Body, 64*1024*1024+1))
	if err != nil || len(data) == 0 || len(data) > 64*1024*1024 {
		return uuid.Nil, errors.New("商品图片大小无效")
	}
	// 先在服务端统一转换为 PNG，覆盖 PNG/JPEG/WebP/GIF/AVIF 等常见格式，
	// 后续通用 AI、裁剪和对象存储不再依赖供应商返回的扩展名或 MIME。
	data, _, _, err = normalizeExtractionImage(data)
	if err != nil {
		return uuid.Nil, fmt.Errorf("商品图片格式不支持：%w", err)
	}
	mimeType := "image/png"
	hash := sha256.Sum256(data)
	hexHash := hex.EncodeToString(hash[:])
	// 旧版本只按商品和内容哈希幂等；同一图片的 MIME/长度发生变化时会与旧失败记录冲突，
	// 任务甚至无法进入创作队列。加入请求参数指纹并升级前缀，兼容旧记录且保留重复提交保护。
	fingerprint := sha256.Sum256([]byte(mimeType + "\x00" + strconv.FormatInt(int64(len(data)), 10)))
	requestKey := "source2:" + source.String() + ":" + hexHash + ":" + hex.EncodeToString(fingerprint[:])[:12]
	asset, err := ensureExtractionAsset(ctx, sc, assetService, assets.UploadRequest{Kind: "source", MimeType: mimeType, SizeBytes: int64(len(data)), SHA256: hexHash}, requestKey, data)
	if err != nil {
		return uuid.Nil, err
	}
	group := uuid.NewSHA1(sc.OrganizationID(), []byte(requestKey))
	sourceName := sanitizeSourceName(productName, productID)
	receipt, err := sourcing.Create(ctx, sc, sourcing.Upload{Prediction: sourcing.Prediction{Name: sourceName, Auto: "garment", Confidence: 100}, Asset: asset.ID, Group: group})
	if err != nil {
		return uuid.Nil, err
	}
	refImage, err := sc.Queries().FindPrimarySourceImageID(ctx, db.FindPrimarySourceImageIDParams{OrgID: pgUUID(sc.OrganizationID()), SourceID: pgUUID(receipt.Item.ID)})
	if err != nil {
		return uuid.Nil, err
	}
	return creative.CreateExtractionPreparation(ctx, sc, receipt.Item.ID, uuid.UUID(refImage.Bytes), asset.ID, productID, sourceName, allowDuplicate)
}

// ensureExtractionAsset 优先复用同幂等键且已就绪的资产，避免重复提取同一图片时触发上传冲突。
func ensureExtractionAsset(ctx context.Context, sc *identity.Scope, assetService *assets.Service, req assets.UploadRequest, requestKey string, data []byte) (assets.Asset, error) {
	if existing, ok, err := assetService.FindReadyByRequest(ctx, sc, req, requestKey); err != nil {
		return assets.Asset{}, err
	} else if ok {
		return existing, nil
	}
	reserved, err := assetService.Upload(ctx, sc, req, requestKey)
	if err != nil {
		return assets.Asset{}, err
	}
	if err := putEchoTikAsset(ctx, reserved.UploadURL, req.MimeType, data); err != nil {
		return assets.Asset{}, err
	}
	return assetService.Complete(ctx, sc, reserved.AssetID)
}

// sanitizeSourceName 清洗商品标题中的路径分隔符与控制字符，满足素材名称校验规则。
func sanitizeSourceName(productName, fallback string) string {
	clean := func(value string) string {
		var b strings.Builder
		for _, r := range strings.TrimSpace(value) {
			if r == '/' || r == '\\' || r == ':' || unicode.IsControl(r) {
				b.WriteRune(' ')
				continue
			}
			b.WriteRune(r)
		}
		text := strings.Join(strings.Fields(b.String()), " ")
		if utf8.RuneCountInString(text) > 255 {
			runes := []rune(text)
			text = strings.TrimSpace(string(runes[:255]))
		}
		return text
	}
	if text := clean(productName); text != "" {
		return text
	}
	if text := clean(fallback); text != "" {
		return text
	}
	return "商品图片"
}

func putEchoTikAsset(ctx context.Context, uploadURL, mimeType string, data []byte) error {
	var last error
	for attempt := 0; attempt < 3; attempt++ {
		put, err := http.NewRequestWithContext(ctx, http.MethodPut, uploadURL, bytes.NewReader(data))
		if err != nil {
			return err
		}
		put.Header.Set("Content-Type", mimeType)
		response, err := http.DefaultClient.Do(put)
		if err == nil {
			_ = response.Body.Close()
			if response.StatusCode >= 200 && response.StatusCode < 300 {
				return nil
			}
			last = fmt.Errorf("商品图片保存失败：HTTP %d", response.StatusCode)
			if response.StatusCode < 500 {
				return last
			}
		} else {
			last = err
		}
		if attempt == 2 {
			break
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(time.Duration(attempt+1) * 200 * time.Millisecond):
		}
	}
	return last
}

func echoTikHandler(service *identity.Service, op string, assetServices ...*assets.Service) gin.HandlerFunc {
	return func(c *gin.Context) {
		ctx, cancel := context.WithTimeout(c.Request.Context(), 8*time.Second)
		defer cancel()
		raw, _ := strings.CutPrefix(c.GetHeader("Authorization"), "Bearer ")
		permission := map[string]string{"listStrategies": "listEchoTikStrategies", "saveStrategy": "saveEchoTikStrategy", "createRun": "runEchoTikCollection", "getRun": "listEchoTikStrategies", "listItems": "listEchoTikItems", "getItem": "getEchoTikItem"}[op]
		var assetService *assets.Service
		if len(assetServices) > 0 {
			assetService = assetServices[0]
		}
		var output any
		err := service.Authorized(ctx, raw, c.Writer.Header().Get("X-Request-ID"), permission, func(sc *identity.Scope) error {
			var err error
			switch op {
			case "listStrategies":
				output, err = listEchoTikStrategies(ctx, sc)
			case "saveStrategy":
				output, err = saveEchoTikStrategy(c, ctx, sc)
			case "createRun":
				output, err = createEchoTikRun(c, ctx, sc, service, assetService)
			case "getRun":
				output, err = getEchoTikRun(ctx, sc, c.Param("id"))
			case "listItems":
				output, err = listEchoTikItems(ctx, sc, c)
			case "getItem":
				output, err = getEchoTikItem(ctx, sc, c.Param("id"))
			}
			return err
		})
		switch {
		case err == nil:
			c.JSON(http.StatusOK, output)
		case errors.Is(err, identity.ErrInput):
			fail(c, 400, "INVALID_ARGUMENT", "采集策略或参数无效", "correct")
		case errors.Is(err, identity.ErrDenied):
			fail(c, 403, "FORBIDDEN", "没有采集权限", "contact_admin")
		case errors.Is(err, identity.ErrCredential):
			fail(c, 401, "SESSION_EXPIRED", "会话已过期", "refresh")
		case errors.Is(err, pgx.ErrNoRows):
			fail(c, 404, "NOT_FOUND", "采集记录不存在", "correct")
		default:
			fail(c, 503, "UPSTREAM_UNAVAILABLE", "采集服务暂不可用", "wait")
		}
	}
}

func listEchoTikStrategies(ctx context.Context, sc *identity.Scope) ([]echoTikStrategyView, error) {
	rows, err := sc.Queries().ListEchoTikStrategies(ctx, pgtype.UUID{Bytes: sc.OrganizationID(), Valid: true})
	if err != nil {
		return nil, err
	}
	result := make([]echoTikStrategyView, 0, len(rows))
	for _, row := range rows {
		var cfg echoTikStrategyConfig
		if err := json.Unmarshal(row.Config, &cfg); err != nil {
			return nil, err
		}
		result = append(result, echoTikStrategyView{ID: uuid.UUID(row.ID.Bytes).String(), Name: row.Name, Config: cfg, Enabled: row.Enabled, UpdatedAt: formatTime(row.UpdatedAt)})
	}
	return result, nil
}

func saveEchoTikStrategy(c *gin.Context, ctx context.Context, sc *identity.Scope) (echoTikStrategyView, error) {
	var in echoTikStrategyInput
	if err := c.ShouldBindJSON(&in); err != nil {
		return echoTikStrategyView{}, identity.ErrInput
	}
	if strings.TrimSpace(in.Name) == "" || len([]rune(in.Name)) > 80 {
		return echoTikStrategyView{}, identity.ErrInput
	}
	cfg, err := normalizeEchoTikConfig(in.Config)
	if err != nil {
		return echoTikStrategyView{}, err
	}
	id := uuid.New()
	if strings.TrimSpace(in.ID) != "" {
		id, err = uuid.Parse(in.ID)
		if err != nil || id == uuid.Nil {
			return echoTikStrategyView{}, identity.ErrInput
		}
	}
	data, _ := json.Marshal(cfg)
	row, err := sc.Queries().UpsertEchoTikStrategy(ctx, pgtype.UUID{Bytes: id, Valid: true}, pgtype.UUID{Bytes: sc.OrganizationID(), Valid: true}, pgtype.UUID{Bytes: sc.Account().Member, Valid: true}, strings.TrimSpace(in.Name), data, in.Enabled)
	if err != nil {
		return echoTikStrategyView{}, err
	}
	return echoTikStrategyView{ID: uuid.UUID(row.ID.Bytes).String(), Name: row.Name, Config: cfg, Enabled: row.Enabled, UpdatedAt: formatTime(row.UpdatedAt)}, nil
}

func createEchoTikRun(c *gin.Context, ctx context.Context, sc *identity.Scope, service *identity.Service, assetService *assets.Service) (echoTikRunView, error) {
	var in echoTikRunInput
	if err := c.ShouldBindJSON(&in); err != nil {
		return echoTikRunView{}, identity.ErrInput
	}
	strategyID, err := uuid.Parse(in.StrategyID)
	if err != nil || strategyID == uuid.Nil {
		return echoTikRunView{}, identity.ErrInput
	}
	if err := sc.Queries().LockEchoTikStrategy(ctx, pgtype.UUID{Bytes: strategyID, Valid: true}); err != nil {
		return echoTikRunView{}, err
	}
	if active, activeErr := sc.Queries().GetActiveEchoTikRun(ctx, pgtype.UUID{Bytes: sc.OrganizationID(), Valid: true}, pgtype.UUID{Bytes: strategyID, Valid: true}); activeErr == nil {
		return echoTikRunViewFromRow(active), nil
	} else if !errors.Is(activeErr, pgx.ErrNoRows) {
		return echoTikRunView{}, activeErr
	}
	rows, err := sc.Queries().ListEchoTikStrategies(ctx, pgtype.UUID{Bytes: sc.OrganizationID(), Valid: true})
	if err != nil {
		return echoTikRunView{}, err
	}
	var strategy db.EchoTikStrategyRow
	for _, row := range rows {
		if row.ID.Bytes == strategyID {
			strategy = row
			break
		}
	}
	if strategy.ID.Bytes == uuid.Nil {
		return echoTikRunView{}, pgx.ErrNoRows
	}
	var cfg echoTikStrategyConfig
	if err := json.Unmarshal(strategy.Config, &cfg); err != nil {
		return echoTikRunView{}, err
	}
	cfg, err = normalizeEchoTikConfig(cfg)
	if err != nil {
		return echoTikRunView{}, err
	}
	vault, err := newCredentialVault(os.Getenv("TAPAMS_CREDENTIAL_KEY"))
	if err != nil {
		return echoTikRunView{}, err
	}
	credentials, err := loadEchoTikCredentials(ctx, sc, vault)
	if err != nil {
		return echoTikRunView{}, err
	}
	configBytes, _ := json.Marshal(cfg)
	run, err := sc.Queries().CreateEchoTikRun(ctx, pgtype.UUID{Bytes: uuid.New(), Valid: true}, pgtype.UUID{Bytes: sc.OrganizationID(), Valid: true}, pgtype.UUID{Bytes: strategyID, Valid: true}, pgtype.UUID{Bytes: sc.Account().Member, Valid: true}, configBytes)
	if err != nil {
		return echoTikRunView{}, err
	}
	view := echoTikRunViewFromRow(run)
	go func() {
		time.Sleep(200 * time.Millisecond)
		executeEchoTik(context.Background(), service.Pool(), sc.OrganizationID(), run.ID.Bytes, strategyID, cfg, credentials, assetService)
	}()
	return view, nil
}

func loadEchoTikCredentials(ctx context.Context, sc *identity.Scope, vault *credentialVault) (echoTikCredentials, error) {
	return loadEchoTikCredentialsFromQueries(ctx, sc.Queries(), pgtype.UUID{Bytes: sc.OrganizationID(), Valid: true}, vault)
}

func loadEchoTikCredentialsFromQueries(ctx context.Context, queries *db.Queries, orgID pgtype.UUID, vault *credentialVault) (echoTikCredentials, error) {
	rows, err := queries.ListIntegrationCredentials(ctx, orgID)
	if err != nil {
		return echoTikCredentials{}, err
	}
	for _, row := range rows {
		if row.Provider != "echotik" || len(row.CredentialCiphertext) == 0 {
			continue
		}
		fields, err := vault.open(row.CredentialCiphertext)
		if err != nil {
			return echoTikCredentials{}, err
		}
		if strings.TrimSpace(fields["username"]) == "" || strings.TrimSpace(fields["password"]) == "" {
			return echoTikCredentials{}, identity.ErrInput
		}
		return echoTikCredentials{fields["username"], fields["password"]}, nil
	}
	return echoTikCredentials{}, identity.ErrInput
}

func getEchoTikRun(ctx context.Context, sc *identity.Scope, raw string) (echoTikRunView, error) {
	id, err := uuid.Parse(raw)
	if err != nil || id == uuid.Nil {
		return echoTikRunView{}, identity.ErrInput
	}
	var row db.EchoTikRunRow
	err = sc.Queries().GetEchoTikRun(ctx, pgtype.UUID{Bytes: sc.OrganizationID(), Valid: true}, pgtype.UUID{Bytes: id, Valid: true}, &row)
	if err != nil {
		return echoTikRunView{}, err
	}
	return echoTikRunViewFromRow(row), nil
}

func listEchoTikItems(ctx context.Context, sc *identity.Scope, c *gin.Context) (gin.H, error) {
	limit, _ := strconv.Atoi(c.DefaultQuery("limit", "40"))
	offset, _ := strconv.Atoi(c.DefaultQuery("offset", "0"))
	if limit < 1 || limit > 200 || offset < 0 {
		return nil, identity.ErrInput
	}
	total, err := sc.Queries().CountEchoTikItems(ctx, pgtype.UUID{Bytes: sc.OrganizationID(), Valid: true})
	if err != nil {
		return nil, err
	}
	rows, err := sc.Queries().ListEchoTikItems(ctx, pgtype.UUID{Bytes: sc.OrganizationID(), Valid: true}, int32(limit), int32(offset))
	if err != nil {
		return nil, err
	}
	items := make([]echoTikItemView, 0, len(rows))
	for _, row := range rows {
		items = append(items, echoTikItemViewFromRow(row))
	}
	return gin.H{"items": items, "limit": limit, "offset": offset, "total": total}, nil
}

func getEchoTikItem(ctx context.Context, sc *identity.Scope, raw string) (echoTikItemView, error) {
	id, err := uuid.Parse(raw)
	if err != nil || id == uuid.Nil {
		return echoTikItemView{}, identity.ErrInput
	}
	row, err := sc.Queries().GetEchoTikItem(ctx, pgtype.UUID{Bytes: sc.OrganizationID(), Valid: true}, pgtype.UUID{Bytes: id, Valid: true})
	if err != nil {
		return echoTikItemView{}, err
	}
	return echoTikItemViewFromRow(row), nil
}

func formatTime(value pgtype.Timestamptz) string {
	if !value.Valid {
		return ""
	}
	return value.Time.UTC().Format(time.RFC3339)
}
func echoTikRunViewFromRow(row db.EchoTikRunRow) echoTikRunView {
	out := echoTikRunView{ID: uuid.UUID(row.ID.Bytes).String(), StrategyID: uuid.UUID(row.StrategyID.Bytes).String(), State: row.State, TotalCount: row.TotalCount, NewCount: row.NewCount, SkippedCount: row.SkippedCount, FailedCount: row.FailedCount}
	if row.LastError != nil {
		out.LastError = *row.LastError
	}
	out.CreatedAt = formatTime(row.CreatedAt)
	out.StartedAt = formatTime(row.StartedAt)
	out.FinishedAt = formatTime(row.FinishedAt)
	return out
}
func echoTikItemViewFromRow(row db.EchoTikItemRow) echoTikItemView {
	var images []string
	_ = json.Unmarshal(row.ImageURLs, &images)
	return echoTikItemView{ID: uuid.UUID(row.ID.Bytes).String(), ExternalProductID: row.ExternalProductID, ProductName: row.ProductName, Region: row.Region, CategoryKey: row.CategoryKey, Keyword: row.Keyword, Board: row.Board, RankNo: row.RankNo.Int32, Status: row.Status, Payload: json.RawMessage(row.Payload), Detail: json.RawMessage(row.Detail), ImageURLs: images, LastError: valueString(row.LastError), FirstSeenAt: formatTime(row.FirstSeenAt), LastSeenAt: formatTime(row.LastSeenAt), CollectedAt: formatTime(row.CollectedAt)}
}
func valueString(value *string) string {
	if value == nil {
		return ""
	}
	return *value
}
func ptrString(value string) *string { return &value }

func executeEchoTik(ctx context.Context, pool *pgxpool.Pool, org uuid.UUID, runID, strategyID uuid.UUID, cfg echoTikStrategyConfig, credentials echoTikCredentials, assetService *assets.Service) {
	// 该函数由 createRun 启动，所有写入都通过组织绑定的短事务完成。
	setRun := func(state string, total, fresh, skipped, failed int32, last *string, started, finished pgtype.Timestamptz) {
		_ = withEchoTikTx(ctx, pool, org, func(q *db.Queries) error {
			return q.UpdateEchoTikRun(ctx, pgtype.UUID{Bytes: org, Valid: true}, pgtype.UUID{Bytes: runID, Valid: true}, state, total, fresh, skipped, failed, last, started, finished)
		})
	}
	now := time.Now()
	setRun("running", 0, 0, 0, 0, nil, pgtype.Timestamptz{Time: now, Valid: true}, pgtype.Timestamptz{})
	products := make([]echoTikCandidate, 0)
	retryProducts := make([]echoTikCandidate, 0)
	failed := 0
	var runError *string
	seen := map[string]bool{}
	newCandidates := 0
	preSkipped := int32(0)
	stop := false
	for _, keyword := range cfg.Keywords {
		for _, board := range cfg.Boards {
			for page := 1; page <= cfg.MaxPages && !stop; page++ {
				items, err := fetchEchoTikGlobalPage(ctx, credentials, keyword, board, cfg, page)
				if err != nil {
					failed++
					if runError == nil {
						runError = ptrString(fmt.Sprintf("%s/%s：%v", keyword, board, err))
					}
					break
				}
				if len(items) == 0 {
					break
				}
				for _, candidate := range items {
					if seen[candidate.ProductID] {
						continue
					}
					seen[candidate.ProductID] = true
					existing, lookupErr := findEchoTikItem(ctx, pool, org, candidate.ProductID)
					if lookupErr == nil {
						if existing.Status == "success" || existing.FailureCount >= 3 {
							preSkipped++
							continue
						}
						retryProducts = append(retryProducts, candidate)
						continue
					}
					if !errors.Is(lookupErr, pgx.ErrNoRows) {
						failed++
						if runError == nil {
							runError = ptrString("查询商品记录：" + lookupErr.Error())
						}
						continue
					}
					products = append(products, candidate)
					newCandidates++
					if newCandidates >= cfg.TargetCount {
						stop = true
						break
					}
				}
			}
		}
	}
	// 失败记录可以重试，但不占用“新增数量”；新商品优先保证达到目标后再处理重试。
	products = append(retryProducts, products...)
	seen = map[string]bool{}
	newCount, skipCount, total := int32(0), preSkipped, int32(0)
	for _, candidate := range products {
		if seen[candidate.ProductID] {
			continue
		}
		seen[candidate.ProductID] = true
		total++
		existing, err := findEchoTikItem(ctx, pool, org, candidate.ProductID)
		isExisting := err == nil
		if isExisting && (existing.Status == "success" || existing.FailureCount >= 3) {
			skipCount++
			continue
		}
		detail, err := fetchEchoTikDetail(ctx, credentials, candidate.ProductID)
		if err != nil {
			failed++
			if runError == nil {
				runError = ptrString("商品详情：" + err.Error())
			}
			_ = saveEchoTikItem(ctx, pool, org, candidate, "failed", nil, nil, ptrString(err.Error()))
			continue
		}
		images, imageErr := downloadEchoTikCovers(ctx, credentials, assetService, org, extractEchoTikImages(detail))
		if imageErr != nil {
			failed++
			lastError := ptrString("商品详情已采集，但图片暂不可用：" + imageErr.Error())
			if runError == nil {
				runError = lastError
			}
			_ = saveEchoTikItem(ctx, pool, org, candidate, "failed", detail, nil, lastError)
			continue
		}
		if err := saveEchoTikItem(ctx, pool, org, candidate, "success", detail, images, nil); err != nil {
			failed++
			if runError == nil {
				runError = ptrString("保存商品：" + err.Error())
			}
			continue
		}
		if !isExisting {
			newCount++
		}
	}
	state := "succeeded"
	if failed > 0 {
		state = "partial_failed"
	}
	setRun(state, total, newCount, skipCount, int32(failed), runError, pgtype.Timestamptz{}, pgtype.Timestamptz{Time: time.Now(), Valid: true})
}

func withEchoTikTx(ctx context.Context, pool *pgxpool.Pool, org uuid.UUID, fn func(*db.Queries) error) error {
	tx, err := pool.Begin(ctx)
	if err != nil {
		return err
	}
	q := db.New(tx)
	if err = q.BindOrganization(ctx, org.String()); err != nil {
		_ = tx.Rollback(ctx)
		return err
	}
	if err = fn(q); err != nil {
		_ = tx.Rollback(ctx)
		return err
	}
	return tx.Commit(ctx)
}

func findEchoTikItem(ctx context.Context, pool *pgxpool.Pool, org uuid.UUID, externalID string) (db.EchoTikItemRow, error) {
	var out db.EchoTikItemRow
	err := withEchoTikTx(ctx, pool, org, func(q *db.Queries) error {
		return q.FindEchoTikItemByExternalID(ctx, pgtype.UUID{Bytes: org, Valid: true}, externalID, &out)
	})
	return out, err
}
func saveEchoTikItem(ctx context.Context, pool *pgxpool.Pool, org uuid.UUID, candidate echoTikCandidate, status string, detail map[string]any, images []string, lastError *string) error {
	payload, _ := json.Marshal(candidate.Payload)
	detailJSON, _ := json.Marshal(detail)
	imagesJSON, _ := json.Marshal(images)
	category := candidate.CategoryKey
	if category == "" {
		category = candidate.Keyword
	}
	return withEchoTikTx(ctx, pool, org, func(q *db.Queries) error {
		_, err := q.UpsertEchoTikItem(ctx, pgtype.UUID{Bytes: uuid.New(), Valid: true}, pgtype.UUID{Bytes: org, Valid: true}, candidate.ProductID, candidate.ProductName, candidate.Region, category, candidate.Keyword, candidate.Board, status, candidate.Rank, payload, detailJSON, imagesJSON, lastError)
		return err
	})
}

// fetchEchoTikGlobalPage 获取指定页的全球榜单数据，调用方负责跨页去重和补足新增数量。
func fetchEchoTikGlobalPage(ctx context.Context, credentials echoTikCredentials, keyword, board string, cfg echoTikStrategyConfig, page int) ([]echoTikCandidate, error) {
	regions := cfg.Regions
	if len(regions) == 0 || strings.EqualFold(regions[0], "global") {
		regions = echoTikRegions
	}
	type result struct {
		items []echoTikCandidate
		err   error
	}
	ch := make(chan result, len(regions))
	var wg sync.WaitGroup
	for _, region := range regions {
		region := region
		wg.Add(1)
		go func() {
			defer wg.Done()
			items, err := fetchEchoTikRegionPage(ctx, credentials, region, keyword, board, cfg, page)
			ch <- result{items, err}
		}()
	}
	wg.Wait()
	close(ch)
	merged := map[string]echoTikCandidate{}
	var firstErr error
	for item := range ch {
		if item.err != nil {
			firstErr = item.err
			continue
		}
		for _, candidate := range item.items {
			if _, ok := merged[candidate.ProductID]; !ok {
				merged[candidate.ProductID] = candidate
			}
		}
	}
	out := make([]echoTikCandidate, 0, len(merged))
	for _, item := range merged {
		out = append(out, item)
	}
	sort.SliceStable(out, func(i, j int) bool {
		return numericEcho(out[j].Payload["total_sale_cnt"])-numericEcho(out[i].Payload["total_sale_cnt"]) > 0
	})
	if len(out) > cfg.TargetCount {
		out = out[:cfg.TargetCount]
	}
	if len(out) == 0 && firstErr != nil {
		return nil, firstErr
	}
	return out, nil
}

func fetchEchoTikRegionPage(ctx context.Context, credentials echoTikCredentials, region, keyword, board string, cfg echoTikStrategyConfig, page int) ([]echoTikCandidate, error) {
	params := url.Values{"region": {region}, "keyword": {keyword}, "product_sort_field": {"1"}, "sort_type": {"1"}, "page_num": {strconv.Itoa(page)}, "page_size": {strconv.Itoa(cfg.TargetCount)}}
	if board == "hot_push" {
		params.Set("product_sort_field", "4")
		params.Set("sales_trend_flag", "1")
	} else if board == "new_candidate" {
		params.Set("product_sort_field", "4")
		start := time.Now().AddDate(0, 0, -cfg.NewDays).Format("20060102")
		params.Set("min_first_crawl_dt", start)
	}
	endpoint := "https://open.echotik.live/api/v3/echotik/product/list?" + params.Encode()
	request, _ := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	request.SetBasicAuth(credentials.Username, credentials.Password)
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		return nil, err
	}
	defer response.Body.Close()
	var body struct {
		Code    int              `json:"code"`
		Message string           `json:"message"`
		Data    []map[string]any `json:"data"`
	}
	if err := json.NewDecoder(response.Body).Decode(&body); err != nil {
		return nil, err
	}
	if response.StatusCode >= 300 || body.Code != 0 {
		return nil, fmt.Errorf("EchoTik %s：%s", region, body.Message)
	}
	out := make([]echoTikCandidate, 0, len(body.Data))
	for index, item := range body.Data {
		id, _ := item["product_id"].(string)
		name, _ := item["product_name"].(string)
		if id == "" || containsExcluded(name, cfg.ExcludeTerms) {
			continue
		}
		out = append(out, echoTikCandidate{ProductID: id, ProductName: name, Region: region, Keyword: keyword, Board: board, Rank: (page-1)*cfg.TargetCount + index + 1, Payload: item})
	}
	return out, nil
}

func fetchEchoTikGlobal(ctx context.Context, credentials echoTikCredentials, keyword, board string, cfg echoTikStrategyConfig) ([]echoTikCandidate, error) {
	return fetchEchoTikGlobalPage(ctx, credentials, keyword, board, cfg, 1)
}

func fetchEchoTikRegion(ctx context.Context, credentials echoTikCredentials, region, keyword, board string, cfg echoTikStrategyConfig) ([]echoTikCandidate, error) {
	params := url.Values{"region": {region}, "keyword": {keyword}, "product_sort_field": {"1"}, "sort_type": {"1"}, "page_num": {"1"}, "page_size": {strconv.Itoa(cfg.TargetCount)}}
	if board == "hot_push" {
		params.Set("product_sort_field", "4")
		params.Set("sales_trend_flag", "1")
	} else if board == "new_candidate" {
		params.Set("product_sort_field", "4")
		start := time.Now().AddDate(0, 0, -cfg.NewDays).Format("20060102")
		params.Set("min_first_crawl_dt", start)
	}
	endpoint := "https://open.echotik.live/api/v3/echotik/product/list?" + params.Encode()
	request, _ := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	request.SetBasicAuth(credentials.Username, credentials.Password)
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		return nil, err
	}
	defer response.Body.Close()
	var body struct {
		Code    int              `json:"code"`
		Message string           `json:"message"`
		Data    []map[string]any `json:"data"`
	}
	if err := json.NewDecoder(response.Body).Decode(&body); err != nil {
		return nil, err
	}
	if response.StatusCode >= 300 || body.Code != 0 {
		return nil, fmt.Errorf("EchoTik %s: %s", region, body.Message)
	}
	out := make([]echoTikCandidate, 0, len(body.Data))
	for index, item := range body.Data {
		id, _ := item["product_id"].(string)
		name, _ := item["product_name"].(string)
		if id == "" || containsExcluded(name, cfg.ExcludeTerms) {
			continue
		}
		out = append(out, echoTikCandidate{ProductID: id, ProductName: name, Region: region, Keyword: keyword, Board: board, Rank: index + 1, Payload: item})
	}
	return out, nil
}
func containsExcluded(value string, terms []string) bool {
	lower := strings.ToLower(value)
	for _, term := range terms {
		if term != "" && strings.Contains(lower, strings.ToLower(term)) {
			return true
		}
	}
	return false
}
func numericEcho(value any) float64 {
	switch v := value.(type) {
	case float64:
		return v
	case int:
		return float64(v)
	case json.Number, nil:
		return 0
	default:
		f, _ := strconv.ParseFloat(fmt.Sprint(v), 64)
		return f
	}
}
func fetchEchoTikDetail(ctx context.Context, credentials echoTikCredentials, productID string) (map[string]any, error) {
	endpoint := "https://open.echotik.live/api/v3/echotik/product/detail?product_ids=" + url.QueryEscape(productID)
	request, _ := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	request.SetBasicAuth(credentials.Username, credentials.Password)
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		return nil, err
	}
	defer response.Body.Close()
	var body struct {
		Code    int              `json:"code"`
		Message string           `json:"message"`
		Data    []map[string]any `json:"data"`
	}
	if err := json.NewDecoder(response.Body).Decode(&body); err != nil {
		return nil, err
	}
	if response.StatusCode >= 300 || body.Code != 0 {
		return nil, fmt.Errorf("EchoTik detail: %s", body.Message)
	}
	if len(body.Data) == 0 {
		return nil, errors.New("EchoTik 未返回商品详情")
	}
	return body.Data[0], nil
}
func extractEchoTikImages(detail map[string]any) []string {
	urls := map[string]bool{}
	var visit func(any, string, bool)
	visit = func(value any, key string, imageContext bool) {
		keyLower := strings.ToLower(key)
		imageContext = imageContext || strings.Contains(keyLower, "image") || strings.Contains(keyLower, "cover") || strings.Contains(keyLower, "pic")
		switch v := value.(type) {
		case string:
			if imageContext && (strings.HasPrefix(v, "http://") || strings.HasPrefix(v, "https://")) {
				urls[v] = true
			}
			if strings.HasPrefix(strings.TrimSpace(v), "[") || strings.HasPrefix(strings.TrimSpace(v), "{") {
				var nested any
				if json.Unmarshal([]byte(v), &nested) == nil {
					visit(nested, key, imageContext)
				}
			}
		case []any:
			for _, item := range v {
				visit(item, key, imageContext)
			}
		case map[string]any:
			for child, item := range v {
				visit(item, child, imageContext)
			}
		}
	}
	visit(detail, "", false)
	out := make([]string, 0, len(urls))
	for item := range urls {
		out = append(out, item)
	}
	sort.Strings(out)
	return out
}

// EchoTik 返回的封面地址不能直接访问，必须先换取临时下载地址（单次最多 10 条）。
func downloadEchoTikCovers(ctx context.Context, credentials echoTikCredentials, assetService *assets.Service, org uuid.UUID, sources []string) ([]string, error) {
	const host = "echosell-images.tos-ap-southeast-1.volces.com"
	eligible := make([]string, 0, len(sources))
	seen := map[string]bool{}
	for _, source := range sources {
		parsed, err := url.Parse(source)
		if err != nil || parsed.Host != host || seen[source] {
			continue
		}
		seen[source] = true
		eligible = append(eligible, source)
	}
	if len(eligible) == 0 {
		return nil, errors.New("EchoTik 图片尚未完成下载，请稍后重试采集")
	}
	out := make([]string, 0, len(eligible))
	for start := 0; start < len(eligible); start += 10 {
		end := start + 10
		if end > len(eligible) {
			end = len(eligible)
		}
		params := url.Values{"cover_urls": {strings.Join(eligible[start:end], ",")}}
		endpoint := "https://open.echotik.live/api/v3/echotik/batch/cover/download?" + params.Encode()
		request, _ := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
		request.SetBasicAuth(credentials.Username, credentials.Password)
		response, err := http.DefaultClient.Do(request)
		if err != nil {
			return out, err
		}
		var body struct {
			Code    int                 `json:"code"`
			Message string              `json:"message"`
			Data    []map[string]string `json:"data"`
		}
		decodeErr := json.NewDecoder(response.Body).Decode(&body)
		response.Body.Close()
		if decodeErr != nil {
			return out, decodeErr
		}
		if response.StatusCode >= 300 || body.Code != 0 {
			return out, fmt.Errorf("EchoTik 图片下载：%s", body.Message)
		}
		signed := map[string]string{}
		for _, mapping := range body.Data {
			for source, destination := range mapping {
				signed[source] = strings.TrimSpace(destination)
			}
		}
		for _, source := range eligible[start:end] {
			if destination := signed[source]; destination != "" {
				out = append(out, destination)
			}
		}
	}
	if len(out) == 0 {
		return nil, errors.New("EchoTik 尚未返回可访问的图片地址，请稍后重试采集")
	}
	if assetService == nil {
		return out, nil
	}
	// EchoTik 返回的是短期签名地址，必须在采集时下载到本组织对象存储，不能把临时地址写入商品记录。
	private := make([]string, 0, len(out))
	for _, signedURL := range out {
		key, err := assetService.SaveRemoteImage(ctx, org, signedURL)
		if err != nil {
			return private, fmt.Errorf("保存 EchoTik 商品图片：%w", err)
		}
		private = append(private, key)
	}
	return private, nil
}

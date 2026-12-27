package httpapi

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"tapams/server/internal/assets"
	"tapams/server/internal/creative"
	"tapams/server/internal/db"
	"tapams/server/internal/identity"
	"tapams/server/internal/miaoshou"
)

type temuRunView struct {
	ID           string `json:"id"`
	BrowserKey   string `json:"browser_key"`
	Keyword      string `json:"keyword"`
	Region       string `json:"region"`
	State        string `json:"state"`
	TargetCount  int32  `json:"target_count"`
	TotalCount   int32  `json:"total_count"`
	NewCount     int32  `json:"new_count"`
	SkippedCount int32  `json:"skipped_count"`
	FailedCount  int32  `json:"failed_count"`
	LastError    string `json:"last_error,omitempty"`
	CreatedAt    string `json:"created_at,omitempty"`
	StartedAt    string `json:"started_at,omitempty"`
	FinishedAt   string `json:"finished_at,omitempty"`
}

type temuItemView struct {
	ID                    string          `json:"id"`
	Platform              string          `json:"platform"`
	Channel               string          `json:"channel"`
	SourceItemID          string          `json:"source_item_id"`
	Title                 string          `json:"title"`
	SourceURL             string          `json:"source_url"`
	Region                string          `json:"region"`
	Keyword               string          `json:"keyword"`
	CollectionBoxDetailID string          `json:"collection_box_detail_id"`
	Status                string          `json:"status"`
	MatchMethod           string          `json:"match_method"`
	MatchConfidence       *float64        `json:"match_confidence"`
	Payload               json.RawMessage `json:"payload"`
	Detail                json.RawMessage `json:"detail"`
	ImageURLs             []string        `json:"image_urls"`
	LastError             string          `json:"last_error,omitempty"`
	FailureCount          int32           `json:"failure_count"`
	FirstSeenAt           string          `json:"first_seen_at,omitempty"`
	LastSeenAt            string          `json:"last_seen_at,omitempty"`
	CollectedAt           string          `json:"collected_at,omitempty"`
	Created               bool            `json:"created"`
}

type temuRunInput struct {
	ID          string `json:"id"`
	BrowserKey  string `json:"browser_key"`
	Keyword     string `json:"keyword"`
	Region      string `json:"region"`
	TargetCount int32  `json:"target_count"`
}

type temuRunUpdateInput struct {
	State        string `json:"state"`
	TotalCount   int32  `json:"total_count"`
	NewCount     int32  `json:"new_count"`
	SkippedCount int32  `json:"skipped_count"`
	FailedCount  int32  `json:"failed_count"`
	LastError    string `json:"last_error"`
}

type temuItemInput struct {
	ID                    string          `json:"id"`
	SourceItemID          string          `json:"source_item_id"`
	Title                 string          `json:"title"`
	SourceURL             string          `json:"source_url"`
	Region                string          `json:"region"`
	Keyword               string          `json:"keyword"`
	CollectionBoxDetailID string          `json:"collection_box_detail_id"`
	Status                string          `json:"status"`
	MatchMethod           string          `json:"match_method"`
	MatchConfidence       *float64        `json:"match_confidence"`
	Payload               json.RawMessage `json:"payload"`
	Detail                json.RawMessage `json:"detail"`
	ImageURLs             []string        `json:"image_urls"`
	LastError             string          `json:"last_error"`
}

type temuRecoverInput struct {
	Keyword     string `json:"keyword"`
	Region      string `json:"region"`
	TargetCount int32  `json:"target_count"`
}

type temuRecoverView struct {
	TotalScanned int32 `json:"total_scanned"`
	NewCount     int32 `json:"new_count"`
	SkippedCount int32 `json:"skipped_count"`
	FailedCount  int32 `json:"failed_count"`
}

var temuImageMigrations sync.Map

func registerTemu(r *gin.Engine, service *identity.Service, assetService *assets.Service) {
	group := r.Group("/api/v1/temu")
	group.GET("/items", temuHandler(service, assetService, "listItems"))
	group.GET("/items/:id", temuHandler(service, assetService, "getItem"))
	group.POST("/items", temuHandler(service, assetService, "saveItem"))
	group.POST("/recover", temuHandler(service, assetService, "recover"))
	group.POST("/runs", temuHandler(service, assetService, "createRun"))
	group.GET("/runs/:id", temuHandler(service, assetService, "getRun"))
	group.PATCH("/runs/:id", temuHandler(service, assetService, "updateRun"))
	group.POST("/extract-ai", temuExtractHandler(service, assetService))
}

// temuExtractHandler 复用 EchoTik 的真实 AI 抠图队列，但按 Temu 商品记录校验图片和商品 ID。
func temuExtractHandler(service *identity.Service, assetService *assets.Service) gin.HandlerFunc {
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
				item, err := getTemuItem(ctx, sc, assetService, itemID.String())
				if err != nil {
					return err
				}
				if !containsTemuImageURL(item.ImageURLs, image.ImageURL) {
					return identity.ErrInput
				}
				extractionURL := temuExtractionImageURL(item, image.ImageURL)
				id, err := createSourceExtraction(ctx, sc, assetService, itemID, item.Title, item.SourceItemID, extractionURL, in.AllowDuplicate, func(parsed *url.URL) bool {
					return strings.HasSuffix(parsed.Host, ".rains3.com") || strings.HasSuffix(parsed.Host, ".kwcdn.com")
				})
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
			fail(c, 400, "INVALID_ARGUMENT", "Temu 商品图片无效或已失效，请刷新后重试", "correct")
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
			slog.Error("Temu AI 抠图提交失败", "request_id", c.Writer.Header().Get("X-Request-ID"), "error_type", fmt.Sprintf("%T", err), "error", err.Error())
			fail(c, 503, "UPSTREAM_UNAVAILABLE", "AI 抠图任务暂时无法提交，请稍后重试", "wait")
		}
	}
}

// temuExtractionImageURL 将已经迁移到对象存储的历史 AVIF 图片回溯到原始
// kwcdn 地址。对象键由原始地址 SHA-256 生成，因此可以精确匹配选中的图片，
// 不会把一件商品的其他图片误当成当前选择。
func temuExtractionImageURL(item temuItemView, selected string) string {
	parsed, err := url.Parse(strings.TrimSpace(selected))
	if err != nil || parsed.Host == "" {
		return selected
	}
	keyHash := strings.TrimPrefix(pathBase(parsed.Path), "/")
	if len(keyHash) != sha256.Size*2 {
		return normalizeTemuCDNURL(selected)
	}
	for _, candidate := range temuImageURLCandidates(item.Payload, item.Detail) {
		for _, value := range []string{candidate, normalizeTemuCDNURL(candidate)} {
			digest := sha256.Sum256([]byte(value))
			if hex.EncodeToString(digest[:]) == keyHash {
				return normalizeTemuCDNURL(candidate)
			}
		}
	}
	return normalizeTemuCDNURL(selected)
}

func temuImageURLCandidates(values ...json.RawMessage) []string {
	seen := map[string]bool{}
	result := make([]string, 0)
	var walk func(any)
	walk = func(value any) {
		switch item := value.(type) {
		case string:
			parsed, err := url.Parse(strings.TrimSpace(item))
			if err == nil && parsed.Scheme == "https" && (parsed.Hostname() == "img.kwcdn.com" || strings.HasSuffix(parsed.Hostname(), ".kwcdn.com")) && !seen[item] {
				seen[item] = true
				result = append(result, item)
			}
		case []any:
			for _, child := range item {
				walk(child)
			}
		case map[string]any:
			for _, child := range item {
				walk(child)
			}
		}
	}
	for _, raw := range values {
		var decoded any
		if json.Unmarshal(raw, &decoded) == nil {
			walk(decoded)
		}
	}
	return result
}

func normalizeTemuCDNURL(raw string) string {
	parsed, err := url.Parse(strings.TrimSpace(raw))
	if err != nil {
		return raw
	}
	host := strings.ToLower(parsed.Hostname())
	if host == "img.kwcdn.com" || strings.HasSuffix(host, ".kwcdn.com") {
		parsed.RawQuery = ""
		parsed.ForceQuery = false
	}
	return parsed.String()
}

func pathBase(value string) string {
	value = strings.TrimRight(value, "/")
	if index := strings.LastIndexByte(value, '/'); index >= 0 {
		return value[index+1:]
	}
	return value
}

// containsTemuImageURL 忽略对象存储预签名 URL 的查询参数，只比较图片的来源域名和路径。
// 这样签名在列表加载和提交抠图之间刷新后，仍能确认它属于当前商品。
func containsTemuImageURL(values []string, target string) bool {
	if containsString(values, target) {
		return true
	}
	want, err := url.Parse(strings.TrimSpace(target))
	if err != nil || want.Scheme != "https" || want.Host == "" || want.Path == "" {
		return false
	}
	for _, value := range values {
		candidate, parseErr := url.Parse(strings.TrimSpace(value))
		if parseErr == nil && candidate.Scheme == want.Scheme && candidate.Host == want.Host && candidate.Path == want.Path {
			return true
		}
	}
	return false
}

func temuHandler(service *identity.Service, assetService *assets.Service, op string) gin.HandlerFunc {
	return func(c *gin.Context) {
		timeout := 60 * time.Second
		if op == "recover" {
			timeout = 120 * time.Second
		}
		ctx, cancel := context.WithTimeout(c.Request.Context(), timeout)
		defer cancel()
		raw, _ := strings.CutPrefix(c.GetHeader("Authorization"), "Bearer ")
		permission := map[string]string{"listItems": "listTemuItems", "getItem": "getTemuItem", "saveItem": "saveTemuCollection", "recover": "runTemuCollection", "createRun": "runTemuCollection", "getRun": "getTemuRun", "updateRun": "runTemuCollection"}[op]
		var output any
		err := service.Authorized(ctx, raw, c.Writer.Header().Get("X-Request-ID"), permission, func(sc *identity.Scope) error {
			var err error
			switch op {
			case "listItems":
				output, err = listTemuItems(ctx, sc, assetService, c)
			case "getItem":
				output, err = getTemuItem(ctx, sc, assetService, c.Param("id"))
			case "saveItem":
				output, err = saveTemuItem(c, ctx, sc, assetService)
			case "recover":
				output, err = recoverTemuCollection(c, ctx, sc, assetService)
			case "createRun":
				output, err = createTemuRun(c, ctx, sc)
			case "getRun":
				output, err = getTemuRun(ctx, sc, c.Param("id"))
			case "updateRun":
				output, err = updateTemuRun(c, ctx, sc, c.Param("id"))
			}
			return err
		})
		switch {
		case err == nil:
			c.JSON(http.StatusOK, output)
		case errors.Is(err, identity.ErrInput):
			fail(c, 400, "INVALID_ARGUMENT", "Temu 采集参数无效", "correct")
		case errors.Is(err, identity.ErrCredential):
			fail(c, 401, "SESSION_EXPIRED", "会话已过期", "refresh")
		case errors.Is(err, identity.ErrDenied):
			fail(c, 403, "FORBIDDEN", "没有 Temu 采集权限", "contact_admin")
		case errors.Is(err, ErrMiaoshouNotConfigured):
			fail(c, 409, "MIAOSHOU_NOT_CONFIGURED", "请先配置妙手 AppKey 和 AppSecret", "settings")
		case errors.Is(err, miaoshou.ErrUnavailable):
			message := "妙手公共采集箱接口暂不可用，请稍后重试"
			if detail := miaoshou.UnavailableDetail(err); detail != "" {
				message += "：" + detail
			}
			fail(c, 503, "MIAOSHOU_UNAVAILABLE", message, "wait")
		case errors.Is(err, pgx.ErrNoRows):
			fail(c, 404, "NOT_FOUND", "Temu 采集记录不存在", "correct")
		default:
			fail(c, 503, "UPSTREAM_UNAVAILABLE", "Temu 采集记录服务暂不可用", "wait")
		}
	}
}

func parseJSON(raw json.RawMessage, fallback []byte) []byte {
	if len(raw) == 0 || !json.Valid(raw) {
		return fallback
	}
	return raw
}

func createTemuRun(c *gin.Context, ctx context.Context, sc *identity.Scope) (temuRunView, error) {
	var in temuRunInput
	if c.ShouldBindJSON(&in) != nil || strings.TrimSpace(in.BrowserKey) == "" || strings.TrimSpace(in.Keyword) == "" || in.TargetCount < 1 || in.TargetCount > 100 {
		return temuRunView{}, identity.ErrInput
	}
	row, err := sc.Queries().CreateTemuRun(ctx, pgtype.UUID{Bytes: uuid.New(), Valid: true}, pgtype.UUID{Bytes: sc.OrganizationID(), Valid: true}, pgtype.UUID{Bytes: sc.Account().Member, Valid: true}, strings.TrimSpace(in.BrowserKey), strings.TrimSpace(in.Keyword), strings.TrimSpace(in.Region), in.TargetCount)
	if err != nil {
		return temuRunView{}, err
	}
	return temuRunViewFromRow(row), nil
}

func updateTemuRun(c *gin.Context, ctx context.Context, sc *identity.Scope, rawID string) (temuRunView, error) {
	id, err := uuid.Parse(rawID)
	if err != nil || id == uuid.Nil {
		return temuRunView{}, identity.ErrInput
	}
	var in temuRunUpdateInput
	if c.ShouldBindJSON(&in) != nil {
		return temuRunView{}, identity.ErrInput
	}
	allowed := map[string]bool{"queued": true, "page_ready": true, "submitted_to_plugin": true, "plugin_acknowledged": true, "waiting_collection_box": true, "collection_box_matched": true, "fetching_detail": true, "downloading_images": true, "running": true, "succeeded": true, "partial_failed": true, "failed": true, "paused": true, "collection_box_timeout": true, "detail_failed": true, "image_failed": true, "cancelled": true}
	if !allowed[in.State] || in.TotalCount < 0 || in.NewCount < 0 || in.SkippedCount < 0 || in.FailedCount < 0 {
		return temuRunView{}, identity.ErrInput
	}
	var last *string
	if strings.TrimSpace(in.LastError) != "" {
		value := strings.TrimSpace(in.LastError)
		last = &value
	}
	var started, finished pgtype.Timestamptz
	if in.State == "running" {
		started = pgtype.Timestamptz{Time: time.Now(), Valid: true}
	}
	if in.State == "succeeded" || in.State == "partial_failed" || in.State == "failed" || in.State == "cancelled" {
		finished = pgtype.Timestamptz{Time: time.Now(), Valid: true}
	}
	if err := sc.Queries().UpdateTemuRun(ctx, pgtype.UUID{Bytes: sc.OrganizationID(), Valid: true}, pgtype.UUID{Bytes: id, Valid: true}, in.State, in.TotalCount, in.NewCount, in.SkippedCount, in.FailedCount, last, started, finished); err != nil {
		return temuRunView{}, err
	}
	row, err := sc.Queries().GetTemuRun(ctx, pgtype.UUID{Bytes: sc.OrganizationID(), Valid: true}, pgtype.UUID{Bytes: id, Valid: true})
	if err != nil {
		return temuRunView{}, err
	}
	return temuRunViewFromRow(row), nil
}

func saveTemuItem(c *gin.Context, ctx context.Context, sc *identity.Scope, assetService *assets.Service) (temuItemView, error) {
	var in temuItemInput
	if c.ShouldBindJSON(&in) != nil || strings.TrimSpace(in.SourceItemID) == "" {
		return temuItemView{}, identity.ErrInput
	}
	allowed := map[string]bool{"candidate": true, "submitted_to_plugin": true, "waiting_collection_box": true, "fetching_detail": true, "downloading_images": true, "completed": true, "failed": true, "needs_review": true}
	if !allowed[in.Status] {
		return temuItemView{}, identity.ErrInput
	}
	id := uuid.New()
	var err error
	if strings.TrimSpace(in.ID) != "" {
		id, err = uuid.Parse(in.ID)
		if err != nil || id == uuid.Nil {
			return temuItemView{}, identity.ErrInput
		}
	}
	imageKeys, imageErr := persistTemuImages(ctx, sc, assetService, in.ImageURLs)
	if imageErr != nil {
		in.Status = "needs_review"
		in.LastError = "图片保存到对象存储失败：" + imageErr.Error()
	}
	row, err := sc.Queries().UpsertTemuItem(ctx, pgtype.UUID{Bytes: id, Valid: true}, pgtype.UUID{Bytes: sc.OrganizationID(), Valid: true}, strings.TrimSpace(in.SourceItemID), strings.TrimSpace(in.Title), strings.TrimSpace(in.SourceURL), strings.TrimSpace(in.Region), strings.TrimSpace(in.Keyword), strings.TrimSpace(in.CollectionBoxDetailID), in.Status, strings.TrimSpace(in.MatchMethod), in.MatchConfidence, parseJSON(in.Payload, []byte("{}")), parseJSON(in.Detail, []byte("{}")), mustJSONImages(imageKeys), optionalError(in.LastError))
	if err != nil {
		return temuItemView{}, err
	}
	return temuItemViewFromRow(ctx, sc, assetService, row)
}

func recoverTemuCollection(c *gin.Context, ctx context.Context, sc *identity.Scope, assetService *assets.Service) (temuRecoverView, error) {
	var in temuRecoverInput
	if c.ShouldBindJSON(&in) != nil {
		return temuRecoverView{}, identity.ErrInput
	}
	if in.TargetCount == 0 {
		in.TargetCount = 5
	}
	if in.TargetCount < 1 || in.TargetCount > 100 {
		return temuRecoverView{}, identity.ErrInput
	}
	client, err := configuredMiaoshouClient(ctx, sc)
	if err != nil {
		return temuRecoverView{}, err
	}
	result := temuRecoverView{}
	for pageNo := 1; pageNo <= 100 && result.NewCount < in.TargetCount; pageNo++ {
		page, err := client.ListCommonCollectBox(ctx, pageNo, 50, "noClaimed", "")
		if err != nil {
			return temuRecoverView{}, err
		}
		if len(page.DetailList) == 0 {
			break
		}
		for _, raw := range page.DetailList {
			result.TotalScanned++
			row := decodeTemuCollectionRow(raw)
			if row.sourceItemID == "" {
				result.FailedCount++
				continue
			}
			existing, existingErr := sc.Queries().GetTemuItemBySourceID(ctx, pgtype.UUID{Bytes: sc.OrganizationID(), Valid: true}, row.sourceItemID)
			if existingErr == nil && (existing.Status == "completed" || existing.FailureCount >= 3) {
				result.SkippedCount++
				continue
			}
			if existingErr != nil && !errors.Is(existingErr, pgx.ErrNoRows) {
				return temuRecoverView{}, existingErr
			}
			status := "completed"
			lastError := ""
			detail := json.RawMessage(`{}`)
			imageURLs := append([]string{}, row.imageURLs...)
			if row.detailID == "" {
				status, lastError = "failed", "妙手公共采集箱记录缺少详情 ID"
			} else if detail, detailErr := client.GetCommonCollectBoxDetail(ctx, row.detailID); detailErr != nil {
				status, lastError = "failed", "读取妙手商品详情失败："+detailErr.Error()
			} else {
				detail = detail
				imageURLs = append(imageURLs, collectTemuImageURLs(detail)...)
			}
			imageURLs = uniqueStrings(imageURLs)
			imageKeys, imageErr := persistTemuImages(ctx, sc, assetService, imageURLs)
			if imageErr != nil {
				status = "needs_review"
				lastError = "图片保存到对象存储失败：" + imageErr.Error()
			} else if status == "completed" && len(imageKeys) == 0 {
				status = "needs_review"
				lastError = "妙手商品详情未返回可用图片"
			}
			payload := parseJSON(raw, []byte(`{}`))
			_, saveErr := sc.Queries().UpsertTemuItem(ctx, pgtype.UUID{Bytes: uuid.New(), Valid: true}, pgtype.UUID{Bytes: sc.OrganizationID(), Valid: true}, row.sourceItemID, row.title, row.sourceURL, strings.TrimSpace(in.Region), strings.TrimSpace(in.Keyword), row.detailID, status, "source_item_id", floatPtr(1), payload, parseJSON(detail, []byte(`{}`)), mustJSONImages(imageKeys), optionalError(lastError))
			if saveErr != nil {
				return temuRecoverView{}, saveErr
			}
			if status == "failed" || status == "needs_review" {
				result.FailedCount++
			} else {
				result.NewCount++
			}
			if result.NewCount >= in.TargetCount {
				break
			}
		}
		if len(page.DetailList) < 50 {
			break
		}
	}
	return result, nil
}

func configuredMiaoshouClient(ctx context.Context, sc *identity.Scope) (miaoshou.Client, error) {
	vault, err := newCredentialVault(os.Getenv("TAPAMS_CREDENTIAL_KEY"))
	if err != nil {
		return miaoshou.Client{}, err
	}
	rows, err := sc.Queries().ListIntegrationCredentials(ctx, pgUUID(sc.OrganizationID()))
	if err != nil {
		return miaoshou.Client{}, err
	}
	for _, row := range rows {
		if row.Provider != "miaoshou" || row.State != "active" || len(row.CredentialCiphertext) == 0 {
			continue
		}
		fields, openErr := vault.open(row.CredentialCiphertext)
		if openErr != nil {
			return miaoshou.Client{}, openErr
		}
		if strings.TrimSpace(fields["app_key"]) == "" || strings.TrimSpace(fields["app_secret"]) == "" {
			return miaoshou.Client{}, ErrMiaoshouNotConfigured
		}
		return miaoshou.Client{AppKey: fields["app_key"], AppSecret: fields["app_secret"]}, nil
	}
	return miaoshou.Client{}, ErrMiaoshouNotConfigured
}

type temuCollectionRow struct {
	detailID     string
	sourceItemID string
	title        string
	sourceURL    string
	imageURLs    []string
}

func decodeTemuCollectionRow(raw json.RawMessage) temuCollectionRow {
	var value map[string]any
	decoder := json.NewDecoder(strings.NewReader(string(raw)))
	decoder.UseNumber()
	if decoder.Decode(&value) != nil {
		return temuCollectionRow{}
	}
	row := temuCollectionRow{
		detailID:  firstJSONText(value["commonCollectBoxDetailId"]),
		title:     firstJSONText(value["title"]),
		sourceURL: "",
		imageURLs: uniqueStrings([]string{firstJSONText(value["thumbnail"]), firstJSONText(value["listThumbnail"])}),
	}
	if sourceList, ok := value["sourceList"].([]any); ok && len(sourceList) > 0 {
		if source, ok := sourceList[0].(map[string]any); ok {
			row.sourceItemID = firstJSONText(source["sourceItemId"])
			row.sourceURL = firstJSONText(source["sourceItemUrl"])
		}
	}
	if row.sourceItemID == "" {
		row.sourceItemID = firstJSONText(value["itemNum"])
	}
	return row
}

func collectTemuImageURLs(raw json.RawMessage) []string {
	var value any
	decoder := json.NewDecoder(strings.NewReader(string(raw)))
	decoder.UseNumber()
	if decoder.Decode(&value) != nil {
		return nil
	}
	result := make([]string, 0)
	var walk func(any, string)
	walk = func(node any, key string) {
		switch item := node.(type) {
		case string:
			lower := strings.ToLower(key)
			if strings.Contains(lower, "img") || strings.Contains(lower, "thumbnail") || lower == "image" {
				result = append(result, item)
			}
		case []any:
			for _, child := range item {
				walk(child, key)
			}
		case map[string]any:
			for childKey, child := range item {
				walk(child, childKey)
			}
		}
	}
	walk(value, "")
	return uniqueStrings(result)
}

func firstJSONText(value any) string {
	switch item := value.(type) {
	case string:
		return strings.TrimSpace(item)
	case json.Number:
		return item.String()
	case float64:
		return strconv.FormatInt(int64(item), 10)
	default:
		return ""
	}
}

func uniqueStrings(values []string) []string {
	seen := make(map[string]struct{}, len(values))
	result := make([]string, 0, len(values))
	for _, value := range values {
		value = strings.TrimSpace(value)
		if value == "" {
			continue
		}
		if _, ok := seen[value]; ok {
			continue
		}
		seen[value] = struct{}{}
		result = append(result, value)
	}
	return result
}

func floatPtr(value float64) *float64 { return &value }

func persistTemuImages(ctx context.Context, sc *identity.Scope, assetService *assets.Service, values []string) ([]string, error) {
	if assetService == nil {
		return values, nil
	}
	keys := make([]string, 0, len(values))
	var firstErr error
	for _, value := range values {
		value = strings.TrimSpace(value)
		if value == "" {
			continue
		}
		if strings.HasPrefix(value, "org/") {
			keys = append(keys, value)
			continue
		}
		key, err := assetService.SaveRemoteImage(ctx, sc.OrganizationID(), value)
		if err != nil {
			if firstErr == nil {
				firstErr = err
			}
			continue
		}
		keys = append(keys, key)
	}
	if len(keys) == 0 && len(values) > 0 && firstErr != nil {
		return keys, firstErr
	}
	return keys, firstErr
}

func mustJSONImages(values []string) []byte {
	if values == nil {
		values = []string{}
	}
	data, _ := json.Marshal(values)
	return data
}
func optionalError(value string) *string {
	value = strings.TrimSpace(value)
	if value == "" {
		return nil
	}
	return &value
}
func listTemuItems(ctx context.Context, sc *identity.Scope, assetService *assets.Service, c *gin.Context) (gin.H, error) {
	limit, e := strconv.Atoi(c.DefaultQuery("limit", "40"))
	if e != nil || limit < 1 || limit > 200 {
		return nil, identity.ErrInput
	}
	offset, e := strconv.Atoi(c.DefaultQuery("offset", "0"))
	if e != nil || offset < 0 {
		return nil, identity.ErrInput
	}
	org := pgtype.UUID{Bytes: sc.OrganizationID(), Valid: true}
	total, err := sc.Queries().CountTemuItems(ctx, org)
	if err != nil {
		return nil, err
	}
	rows, err := sc.Queries().ListTemuItems(ctx, org, int32(limit), int32(offset))
	if err != nil {
		return nil, err
	}
	items := make([]temuItemView, 0, len(rows))
	for _, row := range rows {
		item, e := temuItemViewFromRow(ctx, sc, assetService, row)
		if e != nil {
			return nil, e
		}
		items = append(items, item)
	}
	return gin.H{"items": items, "limit": limit, "offset": offset, "total": total}, nil
}
func getTemuItem(ctx context.Context, sc *identity.Scope, assetService *assets.Service, raw string) (temuItemView, error) {
	id, err := uuid.Parse(raw)
	if err != nil || id == uuid.Nil {
		return temuItemView{}, identity.ErrInput
	}
	row, err := sc.Queries().GetTemuItem(ctx, pgtype.UUID{Bytes: sc.OrganizationID(), Valid: true}, pgtype.UUID{Bytes: id, Valid: true})
	if err != nil {
		return temuItemView{}, err
	}
	return temuItemViewFromRow(ctx, sc, assetService, row)
}
func getTemuRun(ctx context.Context, sc *identity.Scope, raw string) (temuRunView, error) {
	id, err := uuid.Parse(raw)
	if err != nil || id == uuid.Nil {
		return temuRunView{}, identity.ErrInput
	}
	row, err := sc.Queries().GetTemuRun(ctx, pgtype.UUID{Bytes: sc.OrganizationID(), Valid: true}, pgtype.UUID{Bytes: id, Valid: true})
	if err != nil {
		return temuRunView{}, err
	}
	return temuRunViewFromRow(row), nil
}
func temuRunViewFromRow(row db.TemuRunRow) temuRunView {
	return temuRunView{ID: uuid.UUID(row.ID.Bytes).String(), BrowserKey: row.BrowserKey, Keyword: row.Keyword, Region: row.Region, State: row.State, TargetCount: row.TargetCount, TotalCount: row.TotalCount, NewCount: row.NewCount, SkippedCount: row.SkippedCount, FailedCount: row.FailedCount, LastError: valueString(row.LastError), CreatedAt: formatTime(row.CreatedAt), StartedAt: formatTime(row.StartedAt), FinishedAt: formatTime(row.FinishedAt)}
}
func temuItemViewFromRow(ctx context.Context, sc *identity.Scope, assetService *assets.Service, row db.TemuItemRow) (temuItemView, error) {
	var images []string
	_ = json.Unmarshal(row.ImageURLs, &images)
	prefix := "org/" + sc.OrganizationID().String() + "/"
	if assetService != nil && hasExternalTemuImages(images, prefix) {
		scheduleTemuImageMigration(sc, assetService, row, images, prefix)
	}
	for i, key := range images {
		if assetService != nil && strings.HasPrefix(key, prefix) {
			signed, err := assetService.SignedURL(ctx, key)
			if err != nil {
				return temuItemView{}, err
			}
			images[i] = signed
		}
	}
	return temuItemView{ID: uuid.UUID(row.ID.Bytes).String(), Platform: row.Platform, Channel: row.Channel, SourceItemID: row.SourceItemID, Title: row.Title, SourceURL: row.SourceURL, Region: row.Region, Keyword: row.Keyword, CollectionBoxDetailID: row.CollectionBoxDetailID, Status: row.Status, MatchMethod: row.MatchMethod, MatchConfidence: row.MatchConfidence, Payload: json.RawMessage(row.Payload), Detail: json.RawMessage(row.Detail), ImageURLs: images, LastError: valueString(row.LastError), FailureCount: row.FailureCount, FirstSeenAt: formatTime(row.FirstSeenAt), LastSeenAt: formatTime(row.LastSeenAt), CollectedAt: formatTime(row.CollectedAt), Created: row.Created}, nil
}

func hasExternalTemuImages(images []string, prefix string) bool {
	for _, value := range images {
		if strings.TrimSpace(value) != "" && !strings.HasPrefix(value, prefix) {
			return true
		}
	}
	return false
}

// 后台迁移历史图片，列表接口先返回原地址，避免首次打开商品库被下载和上传阻塞。
func scheduleTemuImageMigration(sc *identity.Scope, assetService *assets.Service, row db.TemuItemRow, images []string, prefix string) {
	key := sc.OrganizationID().String() + ":" + uuid.UUID(row.ID.Bytes).String()
	if _, loaded := temuImageMigrations.LoadOrStore(key, struct{}{}); loaded {
		return
	}
	queries := sc.Queries()
	orgID := sc.OrganizationID()
	copyImages := append([]string(nil), images...)
	go func() {
		defer temuImageMigrations.Delete(key)
		migrationCtx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
		defer cancel()
		migrated := append([]string(nil), copyImages...)
		changed := false
		for index, value := range migrated {
			if strings.TrimSpace(value) == "" || strings.HasPrefix(value, prefix) {
				continue
			}
			itemCtx, itemCancel := context.WithTimeout(migrationCtx, 8*time.Second)
			objectKey, err := assetService.SaveRemoteImage(itemCtx, orgID, value)
			itemCancel()
			if err != nil {
				continue
			}
			migrated[index] = objectKey
			changed = true
		}
		if !changed {
			return
		}
		encoded, err := json.Marshal(migrated)
		if err != nil {
			return
		}
		_ = queries.UpdateTemuItemImages(migrationCtx, pgtype.UUID{Bytes: orgID, Valid: true}, row.ID, encoded)
	}()
}

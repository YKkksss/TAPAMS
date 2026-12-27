package httpapi

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/draw"
	_ "image/gif"
	_ "image/jpeg"
	"image/png"
	"strconv"
	"strings"
	"time"

	_ "github.com/gen2brain/avif"
	"github.com/google/uuid"
	_ "golang.org/x/image/bmp"
	_ "golang.org/x/image/tiff"
	_ "golang.org/x/image/webp"

	"tapams/server/internal/assets"
	"tapams/server/internal/creative"
	"tapams/server/internal/identity"
	"tapams/server/internal/suanzhou"
)

var (
	errExtractionAnalysisFailed = errors.New("抠图前置图片分析失败")
	errExtractionNeedsReview    = errors.New("抠图前置图片需要人工确认")
)

const extractionAnalysisPrompt = `你是服装印花图片分析器。请分析这张商品图片，为后续自动抠图提供结构化数据。
只返回 JSON，不要返回 Markdown、解释文字或代码围栏。
字段要求：layout 只能是 single、front_back、unknown；panels 是展示区域数组。
每个 panel 只需要包含 surface（front、back、unknown 之一）和 confidence（0 到 1）。不要返回任何坐标、bbox、位置、比例或贴图区域字段。
如果图片左右同时展示正面和背面，layout 返回 front_back，并按图片从左到右返回 front、back 两个 panel；不要把两面的印花合并。
系统会在 front_back 时按左右两半固定拆分原图，模板可印区负责后续贴图位置和大小。
如果无法可靠判断，请返回 unknown 或降低 confidence，不要猜测。
JSON 示例：{"layout":"single","panels":[{"surface":"front","confidence":0.95}]}`

type extractionAnalysis struct {
	Layout string          `json:"layout"`
	Panels []analysisPanel `json:"panels"`
}

type analysisPanel struct {
	Surface    string  `json:"surface"`
	Confidence float64 `json:"confidence"`
}

func analyzeExtractionImage(ctx context.Context, sc *identity.Scope, data []byte, mimeType string) (extractionAnalysis, error) {
	client, err := generalAIClient(ctx, sc)
	if err != nil {
		return extractionAnalysis{}, err
	}
	if len(data) == 0 || len(data) > 12*1024*1024 {
		return extractionAnalysis{}, fmt.Errorf("%w：分析图片超过通用 AI 的 12MB 限制", errExtractionAnalysisFailed)
	}
	encoded := base64.StdEncoding.EncodeToString(data)
	var lastErr error
	for attempt := 0; attempt < 2; attempt++ {
		result, err := client.Chat(ctx, suanzhou.ChatRequest{
			Prompt:       extractionAnalysisPrompt,
			ImageDataURL: "data:" + mimeType + ";base64," + encoded,
			MaxTokens:    1800,
			Temperature:  0.1,
		})
		if err != nil {
			lastErr = err
		} else {
			var analysis extractionAnalysis
			if err := json.Unmarshal([]byte(extractJSON(result.Content)), &analysis); err != nil {
				lastErr = errors.New("通用 AI 返回的分析结果不是有效 JSON")
			} else if err := validateExtractionAnalysis(analysis); err != nil {
				return extractionAnalysis{}, fmt.Errorf("%w：%v", errExtractionNeedsReview, err)
			} else {
				return analysis, nil
			}
		}
		if attempt == 0 {
			select {
			case <-ctx.Done():
				return extractionAnalysis{}, fmt.Errorf("%w：%v", errExtractionAnalysisFailed, ctx.Err())
			case <-time.After(350 * time.Millisecond):
			}
		}
	}
	return extractionAnalysis{}, fmt.Errorf("%w：%v", errExtractionAnalysisFailed, lastErr)
}

func extractJSON(value string) string {
	value = strings.TrimSpace(value)
	value = strings.TrimPrefix(value, "```json")
	value = strings.TrimPrefix(value, "```JSON")
	value = strings.TrimSuffix(value, "```")
	start, end := strings.IndexByte(value, '{'), strings.LastIndexByte(value, '}')
	if start >= 0 && end > start {
		return value[start : end+1]
	}
	return value
}

func validateExtractionAnalysis(value extractionAnalysis) error {
	if value.Layout != "single" && value.Layout != "front_back" && value.Layout != "unknown" {
		return fmt.Errorf("layout 无效：%s", value.Layout)
	}
	if len(value.Panels) == 0 {
		return errors.New("没有识别到衣服展示区域")
	}
	if value.Layout == "front_back" && len(value.Panels) < 2 {
		return errors.New("判断为正反面展示，但没有返回两个独立区域")
	}
	if value.Layout == "single" && len(value.Panels) != 1 {
		return errors.New("单面展示必须只返回一个区域")
	}
	surfaces := map[string]bool{}
	for i, panel := range value.Panels {
		if panel.Confidence < 0 || panel.Confidence > 1 {
			return fmt.Errorf("第 %d 个区域置信度无效", i+1)
		}
		if panel.Confidence < extractionAutoConfidence {
			return fmt.Errorf("第 %d 个区域置信度 %.2f 低于自动处理阈值 %.2f", i+1, panel.Confidence, extractionAutoConfidence)
		}
		if panel.Surface != "" && panel.Surface != "unknown" {
			if panel.Surface != "front" && panel.Surface != "back" {
				return fmt.Errorf("第 %d 个区域面别无效：%s", i+1, panel.Surface)
			}
			if surfaces[panel.Surface] && value.Layout == "front_back" {
				return fmt.Errorf("正反面区域重复标记为 %s", panel.Surface)
			}
			surfaces[panel.Surface] = true
		}
	}
	if value.Layout == "front_back" && (!surfaces["front"] || !surfaces["back"]) {
		return errors.New("正反面展示必须分别标记 front 和 back")
	}
	return nil
}

const (
	extractionAutoConfidence = 0.55
)

// normalizeExtractionImage 统一将常见栅格图片转换成 PNG。这样通用 AI、裁剪器和
// 对象存储只需要处理一种稳定格式，同时保留原图内容和透明通道。
func normalizeExtractionImage(data []byte) ([]byte, int, int, error) {
	img, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		return nil, 0, 0, fmt.Errorf("图片无法解码（支持 PNG、JPEG、WebP、GIF、BMP、TIFF、AVIF）：%w", err)
	}
	if img.Bounds().Dx() <= 0 || img.Bounds().Dy() <= 0 || img.Bounds().Dx() > 32000 || img.Bounds().Dy() > 32000 {
		return nil, 0, 0, errors.New("图片尺寸超出支持范围")
	}
	var encoded bytes.Buffer
	if err := png.Encode(&encoded, img); err != nil {
		return nil, 0, 0, fmt.Errorf("图片转换 PNG 失败：%w", err)
	}
	return encoded.Bytes(), img.Bounds().Dx(), img.Bounds().Dy(), nil
}

func normalizedSurface(value string) string {
	switch value {
	case "front", "back", "sleeve":
		return value
	default:
		return "unknown"
	}
}

// prepareExtractionPanels 分析原图，并在识别到正反面拼图时本地裁剪为独立参考图。
// 单面图复用原始 asset，避免一次额外编码造成清晰度损失。
func prepareExtractionPanels(ctx context.Context, sc *identity.Scope, assetService *assets.Service, source uuid.UUID, originalAsset uuid.UUID, data []byte, mimeType string, productID string) ([]creative.ExtractionPanel, error) {
	analysis, err := analyzeExtractionImage(ctx, sc, data, mimeType)
	if err != nil {
		status := "failed"
		if errors.Is(err, errExtractionNeedsReview) {
			status = "needs_review"
		}
		width, height := imageDimensions(data)
		_ = sc.Queries().SaveExtractionAnalysis(ctx, sc.OrganizationID(), source, originalAsset, productID, "unknown", status, nil, err.Error(), "suanzhou-general", extractionPromptVersion, width, height)
		return nil, err
	}
	encoded, marshalErr := json.Marshal(analysis)
	if marshalErr != nil {
		return nil, fmt.Errorf("%w：分析结果无法保存", errExtractionAnalysisFailed)
	}
	width, height := imageDimensions(data)
	if err := sc.Queries().SaveExtractionAnalysis(ctx, sc.OrganizationID(), source, originalAsset, productID, analysis.Layout, "succeeded", encoded, "", "suanzhou-general", extractionPromptVersion, width, height); err != nil {
		return nil, fmt.Errorf("抠图分析记录保存失败：%w", err)
	}
	if analysis.Layout == "unknown" || len(analysis.Panels) == 0 {
		return nil, fmt.Errorf("%w：无法确认图片中的衣服展示区域", errExtractionNeedsReview)
	}
	if (analysis.Layout == "front_back" || analysis.Layout == "multi_panel") && len(analysis.Panels) < 2 {
		return nil, fmt.Errorf("%w：正反面展示区域不完整", errExtractionNeedsReview)
	}
	if analysis.Layout == "single" && len(analysis.Panels) > 1 {
		analysis.Panels = analysis.Panels[:1]
	}
	panels := make([]creative.ExtractionPanel, 0, len(analysis.Panels))
	for index, panel := range analysis.Panels {
		surface := normalizedSurface(panel.Surface)
		if surface == "unknown" {
			if analysis.Layout == "single" {
				surface = "front"
			} else {
				return nil, fmt.Errorf("%w：第 %d 个区域无法确认是正面还是背面", errExtractionNeedsReview, index+1)
			}
		}
		assetID := originalAsset
		if len(analysis.Panels) > 1 {
			crop, err := cropPanel(data, index, len(analysis.Panels))
			if err != nil {
				return nil, fmt.Errorf("%w：第 %d 个展示区域裁剪失败：%v", errExtractionNeedsReview, index+1, err)
			}
			hash := sha256Hex(crop)
			panelKey := "source-panel:" + source.String() + ":" + strconv.Itoa(index) + ":" + hash[:24]
			completed, err := ensureExtractionAsset(ctx, sc, assetService, assets.UploadRequest{Kind: "source", MimeType: "image/png", SizeBytes: int64(len(crop)), SHA256: hash}, panelKey, crop)
			if err != nil {
				return nil, err
			}
			assetID = completed.ID
		}
		panels = append(panels, creative.ExtractionPanel{Asset: assetID, Side: surface})
	}
	return panels, nil
}

const extractionPromptVersion = "garment-layout-v3-template-regions"

func imageDimensions(data []byte) (int, int) {
	config, _, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil {
		return 0, 0
	}
	return config.Width, config.Height
}

// cropPanel 按固定的左右等分拆分正反面商品图，不使用 AI 返回的坐标。
func cropPanel(data []byte, index, total int) ([]byte, error) {
	if total != 2 || index < 0 || index >= total {
		return nil, errors.New("双面图片拆分参数无效")
	}
	img, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		return nil, err
	}
	bounds := img.Bounds()
	width := bounds.Dx() / total
	x0 := index * width
	x1 := (index + 1) * width
	if index == total-1 {
		x1 = bounds.Dx()
	}
	y0, y1 := 0, bounds.Dy()
	if x1 <= x0 || y1 <= y0 {
		return nil, errors.New("裁剪区域为空")
	}
	region := image.NewRGBA(image.Rect(0, 0, x1-x0, y1-y0))
	draw.Draw(region, region.Bounds(), img, image.Point{X: x0 + bounds.Min.X, Y: y0 + bounds.Min.Y}, draw.Src)
	var output bytes.Buffer
	if err := png.Encode(&output, region); err != nil {
		return nil, err
	}
	return output.Bytes(), nil
}

func sha256Hex(data []byte) string {
	value := sha256.Sum256(data)
	return hex.EncodeToString(value[:])
}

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
	"math"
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

const extractionAnalysisPrompt = `你是服装印花图片分析器。请分析这张商品图片，为后续自动抠图和贴图提供结构化数据。
只返回 JSON，不要返回 Markdown、解释文字或代码围栏。
字段要求：layout 只能是 single、front_back、multi_panel、unknown；panels 是展示区域数组。
每个 panel 必须包含 surface（front、back、sleeve、unknown 之一）、panel_bbox、garment_bbox、print_bbox、confidence。
所有 bbox 都是相对于它们的父区域的归一化 [x,y,width,height]，取值范围 0 到 1：panel_bbox 相对于整张图片，garment_bbox 和 print_bbox 相对于该 panel。
garment_bbox 表示衣服主体区域，print_bbox 表示衣服上的主要印花区域。若没有可见印花，print_bbox 返回 null。
如果图片左右同时展示正面和背面，layout 返回 front_back，并分别返回两个 panel；不要把两面的印花合并。
如果无法可靠判断，请返回 unknown 或降低 confidence，不要猜测。
JSON 示例：{"layout":"single","panels":[{"surface":"front","panel_bbox":[0,0,1,1],"garment_bbox":[0.1,0.1,0.8,0.8],"print_bbox":[0.3,0.3,0.4,0.2],"confidence":0.95}]}`

type extractionAnalysis struct {
	Layout string          `json:"layout"`
	Panels []analysisPanel `json:"panels"`
}

type analysisPanel struct {
	Surface     string    `json:"surface"`
	PanelBBox   []float64 `json:"panel_bbox"`
	GarmentBBox []float64 `json:"garment_bbox"`
	PrintBBox   []float64 `json:"print_bbox"`
	Confidence  float64   `json:"confidence"`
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
	if value.Layout != "single" && value.Layout != "front_back" && value.Layout != "multi_panel" && value.Layout != "unknown" {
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
		if !validBox(panel.PanelBBox) || !validBox(panel.GarmentBBox) {
			return fmt.Errorf("第 %d 个衣服区域坐标无效", i+1)
		}
		if !boxContained(panel.GarmentBBox, []float64{0, 0, 1, 1}, 0) {
			return fmt.Errorf("第 %d 个衣服区域超出展示区域", i+1)
		}
		if panel.PrintBBox != nil && !validBox(panel.PrintBBox) {
			return fmt.Errorf("第 %d 个印花区域坐标无效", i+1)
		}
		if panel.PrintBBox != nil && !boxContained(panel.PrintBBox, panel.GarmentBBox, 0.025) {
			return fmt.Errorf("第 %d 个印花区域超出衣服区域允许范围", i+1)
		}
		if panel.Confidence < 0 || panel.Confidence > 1 {
			return fmt.Errorf("第 %d 个区域置信度无效", i+1)
		}
		if panel.Confidence < extractionAutoConfidence {
			return fmt.Errorf("第 %d 个区域置信度 %.2f 低于自动处理阈值 %.2f", i+1, panel.Confidence, extractionAutoConfidence)
		}
		if panel.Surface != "" && panel.Surface != "unknown" {
			if surfaces[panel.Surface] && value.Layout == "front_back" {
				return fmt.Errorf("正反面区域重复标记为 %s", panel.Surface)
			}
			surfaces[panel.Surface] = true
		}
	}
	for i := 0; i < len(value.Panels); i++ {
		for j := i + 1; j < len(value.Panels); j++ {
			if overlapRatio(value.Panels[i].PanelBBox, value.Panels[j].PanelBBox) > extractionPanelOverlapLimit {
				return fmt.Errorf("第 %d、%d 个展示区域明显重叠", i+1, j+1)
			}
		}
	}
	return nil
}

const (
	extractionAutoConfidence    = 0.55
	extractionPanelOverlapLimit = 0.35
)

// boxContained 判断内框相对外框的越界量是否在允许误差内。
func boxContained(inner, outer []float64, tolerance float64) bool {
	if !validBox(inner) || !validBox(outer) {
		return false
	}
	return inner[0] >= outer[0]-tolerance && inner[1] >= outer[1]-tolerance &&
		inner[0]+inner[2] <= outer[0]+outer[2]+tolerance && inner[1]+inner[3] <= outer[1]+outer[3]+tolerance
}

func overlapRatio(a, b []float64) float64 {
	if !validBox(a) || !validBox(b) {
		return 0
	}
	x1, y1 := math.Max(a[0], b[0]), math.Max(a[1], b[1])
	x2, y2 := math.Min(a[0]+a[2], b[0]+b[2]), math.Min(a[1]+a[3], b[1]+b[3])
	if x2 <= x1 || y2 <= y1 {
		return 0
	}
	intersection := (x2 - x1) * (y2 - y1)
	return intersection / math.Min(a[2]*a[3], b[2]*b[3])
}

func validBox(box []float64) bool {
	return len(box) == 4 && finite(box[0]) && finite(box[1]) && finite(box[2]) && finite(box[3]) &&
		box[0] >= 0 && box[1] >= 0 && box[2] > 0 && box[3] > 0 && box[0]+box[2] <= 1.001 && box[1]+box[3] <= 1.001
}

func finite(value float64) bool { return !math.IsNaN(value) && !math.IsInf(value, 0) }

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

func buildPlacement(panel analysisPanel, layout, surface string) (json.RawMessage, error) {
	bindingID := uuid.NewString()
	placement := map[string]any{
		"version":              1,
		"available":            panel.PrintBBox != nil,
		"placement_binding_id": bindingID,
		"layout":               layout,
		"surface":              surface,
		"panel_bbox":           panel.PanelBBox,
		"garment_bbox":         panel.GarmentBBox,
		"print_bbox":           panel.PrintBBox,
		"confidence":           panel.Confidence,
		"coordinate_space":     "image_normalized",
	}
	if panel.PrintBBox != nil {
		p, panelBox := panel.PrintBBox, panel.PanelBBox
		x := clamp(panelBox[0] + p[0]*panelBox[2])
		y := clamp(panelBox[1] + p[1]*panelBox[3])
		right := clamp(panelBox[0] + (p[0]+p[2])*panelBox[2])
		bottom := clamp(panelBox[1] + (p[1]+p[3])*panelBox[3])
		placement["normalized_quad"] = []map[string]float64{
			{"x": x, "y": y},
			{"x": right, "y": y},
			{"x": right, "y": bottom},
			{"x": x, "y": bottom},
		}
		placement["rotation_deg"] = 0
	}
	raw, err := json.Marshal(placement)
	return raw, err
}

func normalizedSurface(value string) string {
	switch value {
	case "front", "back", "sleeve":
		return value
	default:
		return "unknown"
	}
}

func clamp(value float64) float64 {
	if value < 0 {
		return 0
	}
	if value > 1 {
		return 1
	}
	return value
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
		placement, err := buildPlacement(panel, analysis.Layout, surface)
		if err != nil {
			return nil, err
		}
		assetID := originalAsset
		if len(analysis.Panels) > 1 {
			crop, err := cropPanel(data, panel.PanelBBox)
			if err != nil {
				return nil, fmt.Errorf("%w：第 %d 个展示区域裁剪失败：%v", errExtractionNeedsReview, index+1, err)
			}
			hash := sha256Hex(crop)
			reserved, err := assetService.Upload(ctx, sc, assets.UploadRequest{Kind: "source", MimeType: "image/png", SizeBytes: int64(len(crop)), SHA256: hash}, "source-panel:"+source.String()+":"+productID+":"+strconv.Itoa(index)+":"+hash[:16])
			if err != nil {
				return nil, err
			}
			if err := putEchoTikAsset(ctx, reserved.UploadURL, "image/png", crop); err != nil {
				return nil, err
			}
			completed, err := assetService.Complete(ctx, sc, reserved.AssetID)
			if err != nil {
				return nil, err
			}
			assetID = completed.ID
		}
		panels = append(panels, creative.ExtractionPanel{Asset: assetID, Side: surface, Placement: placement})
	}
	return panels, nil
}

const extractionPromptVersion = "garment-layout-v2"

func imageDimensions(data []byte) (int, int) {
	config, _, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil {
		return 0, 0
	}
	return config.Width, config.Height
}

func cropPanel(data []byte, box []float64) ([]byte, error) {
	img, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		return nil, err
	}
	bounds := img.Bounds()
	marginX, marginY := box[2]*0.03, box[3]*0.03
	x0 := int(math.Floor(math.Max(0, box[0]-marginX) * float64(bounds.Dx())))
	y0 := int(math.Floor(math.Max(0, box[1]-marginY) * float64(bounds.Dy())))
	x1 := int(math.Ceil(math.Min(1, box[0]+box[2]+marginX) * float64(bounds.Dx())))
	y1 := int(math.Ceil(math.Min(1, box[1]+box[3]+marginY) * float64(bounds.Dy())))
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

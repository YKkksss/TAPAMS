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

	_ "github.com/gen2brain/avif"
	"github.com/google/uuid"
	_ "golang.org/x/image/bmp"
	_ "golang.org/x/image/tiff"
	_ "golang.org/x/image/webp"

	"tapams/server/internal/assets"
	"tapams/server/internal/creative"
	"tapams/server/internal/db"
	"tapams/server/internal/identity"
	"tapams/server/internal/suanzhou"
)

var (
	errExtractionAnalysisFailed = errors.New("抠图前置图片分析失败")
	errExtractionNeedsReview    = errors.New("抠图前置图片需要人工确认")
)

var extractionAnalysisPrompt = `你是服装印花图片分析器。只关注目标商品外衣本身的可印布面。先定位每件衣服的正背和真实边界，再只在各自布面内寻找印花，衣服以外不要识别或转录。忽略角标、品牌栏、广告字、面料特写、包装袋、吊牌、领口内标、拉链及内搭。叠加在衣服上的海报水印不属于衣服。判断是否跨过边界、折痕或跨越前后两件衣服、是否与画面边缘排版一致。勿因文字或商标就排除真实印花。分清穿着者的左右：正面图的画面右侧为穿着者左侧，背面相反。正反面可能叠放，不能假定固定左右顺序或对半裁切。按` + strings.Join(db.PrintParts[:], "、") + `这十个部位逐一检查。胸口中央横排字也归前胸大图并写明胸前中央。穿着者左下摆必须标成左前下摆，右下摆标成右前下摆，居中才用前下摆。袖子按穿着者左右命名，side 填实际可见的面。竖排文字跨越袖口或与海报边缘对齐时标疑似。小图标也要检查。一个部位内紧邻的字、图案、星星等装饰属于同一组，分开的胸标和下摆要分组。同一图案出现在两处需要分别记录。看不清、疑似水印或外贴图案请列为疑似，禁止补全不可见信息、禁止猜厘米。返回简洁 JSON，无 markdown。{"layout":"single|front_back|unknown","panels":[{"surface":"front|back","confidence":0.95,"box":[x1,y1,x2,y2]}],"prints":[{"part":"十个部位之一","side":"front|back","where":"穿着者视角的简短中文位置","motif":"图案可见内容，不超过25字","box":[x1,y1,x2,y2],"state":"确定|疑似","reason":"15字内说明"}],"excluded":["覆盖服装的疑似干扰项和简要原因"]}。panels 的 box 是衣服外框，prints 的 box 是每个完整印花的紧致外接矩形，含边缘小装饰，不能包整件衣服。以整个原图左上角为(0,0)，右下角为(1000,1000)，x向右、y向下。`

type detectedPrint struct {
	Part   string `json:"part"`
	Side   string `json:"side"`
	Where  string `json:"where"`
	Motif  string `json:"motif"`
	Box    []int  `json:"box"`
	State  string `json:"state"`
	Reason string `json:"reason"`
}

type extractionAnalysis struct {
	Prints   []detectedPrint `json:"prints"`
	Excluded []string        `json:"excluded,omitempty"`
	Layout   string          `json:"layout"`
	Panels   []analysisPanel `json:"panels"`
}

type analysisPanel struct {
	Box        []int   `json:"box,omitempty"`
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
	result, err := client.Chat(ctx, suanzhou.ChatRequest{
		Prompt:       extractionAnalysisPrompt,
		ImageDataURL: "data:" + mimeType + ";base64," + encoded,
		MaxTokens:    4000,
		Temperature:  0.1,
	})
	// 付费请求结果未知时不自动重发，保留任务供人工复核。
	if err != nil {
		return extractionAnalysis{}, fmt.Errorf("%w：%v", errExtractionAnalysisFailed, err)
	}
	var analysis extractionAnalysis
	if err := json.Unmarshal([]byte(extractJSON(result.Content)), &analysis); err != nil {
		return extractionAnalysis{}, fmt.Errorf("%w：通用 AI 返回的分析结果不是有效 JSON", errExtractionAnalysisFailed)
	}
	if err := validateExtractionAnalysis(analysis); err != nil {
		return extractionAnalysis{}, fmt.Errorf("%w：%v", errExtractionNeedsReview, err)
	}
	return analysis, nil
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
	if len(value.Panels) == 0 || len(value.Panels) > 2 {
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
		if len(panel.Box) > 0 && !validPrintBox(panel.Box) {
			return errors.New("衣服外框无效")
		}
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

func validPrintBox(b []int) bool { return db.ValidPrintBox(b) }

// 防止海报边角广告被误报为确定印花。允许袖口和下摆超过估算衣框少许。
func insideGarment(box, garment []int) bool {
	if !validPrintBox(box) || !validPrintBox(garment) {
		return false
	}
	w := max(0, min(box[2], garment[2])-max(box[0], garment[0]))
	h := max(0, min(box[3], garment[3])-max(box[1], garment[1]))
	return 5*w*h >= 4*(box[2]-box[0])*(box[3]-box[1])
}

// 可疑水印不触发付费抠图。局部异常不影响其余可用部位，原始候选均留在分析记录中。
func checkedPrints(a extractionAnalysis) (valid []detectedPrint, skipped []string) {
	if a.Layout == "unknown" || len(a.Prints) > 20 {
		return nil, []string{"无法确认衣服或候选数量异常"}
	}
	garments := map[string][]int{}
	for _, panel := range a.Panels {
		garments[panel.Surface] = panel.Box
	}
	seen := map[string]bool{}
	for _, p := range a.Prints {
		side := db.PartSide(p.Part)
		if side == "" || !insideGarment(p.Box, garments[p.Side]) || (side != p.Side && p.Part != "左袖" && p.Part != "右袖") || p.State != "确定" || len([]rune(p.Motif)) > 100 || seen[p.Part] {
			skipped = append(skipped, p.Part+"（疑似、重复或位置无效）")
			continue
		}
		seen[p.Part] = true
		valid = append(valid, p)
	}
	return
}

// 原图只解码一次。四周留出少量上下文，保留靠边的文字和细线。
func cropPrint(img image.Image, box []int) ([]byte, error) {
	if !validPrintBox(box) {
		return nil, errors.New("印花定位框无效")
	}
	b := img.Bounds()
	w, h := b.Dx(), b.Dy()
	padx, pady := max(2, (box[2]-box[0])*w/12000), max(2, (box[3]-box[1])*h/12000)
	rect := image.Rect(box[0]*w/1000-padx, box[1]*h/1000-pady, (box[2]*w+999)/1000+padx, (box[3]*h+999)/1000+pady).Add(b.Min).Intersect(b)
	if rect.Empty() {
		return nil, errors.New("印花区域为空")
	}
	region := image.NewNRGBA(image.Rect(0, 0, rect.Dx(), rect.Dy()))
	draw.Draw(region, region.Bounds(), img, rect.Min, draw.Src)
	var output bytes.Buffer
	if err := png.Encode(&output, region); err != nil {
		return nil, err
	}
	return output.Bytes(), nil
}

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
	prints, skipped := checkedPrints(analysis)
	status := "succeeded"
	note := strings.Join(skipped, "、")
	if len(prints) == 0 || len(skipped) > 0 {
		status = "needs_review"
	}
	if len(prints) == 0 && note == "" {
		note = "未定位到可确认的印花，请核对参考图"
	}
	if err := sc.Queries().SaveExtractionAnalysis(ctx, sc.OrganizationID(), source, originalAsset, productID, analysis.Layout, status, encoded, note, "suanzhou-general", extractionPromptVersion, width, height); err != nil {
		return nil, fmt.Errorf("抠图分析记录保存失败：%w", err)
	}
	if len(prints) == 0 {
		return nil, fmt.Errorf("%w：%s", errExtractionNeedsReview, note)
	}
	img, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		return nil, err
	}
	panels := make([]creative.ExtractionPanel, 0, len(prints))
	for index, p := range prints {
		crop, err := cropPrint(img, p.Box)
		if err != nil {
			return nil, fmt.Errorf("%w：%s裁剪失败：%v", errExtractionNeedsReview, p.Part, err)
		}
		hash := sha256Hex(crop)
		key := "source-panel:" + source.String() + ":" + strconv.Itoa(index) + ":" + hash[:24]
		asset, err := ensureExtractionAsset(ctx, sc, assetService, assets.UploadRequest{Kind: "source", MimeType: "image/png", SizeBytes: int64(len(crop)), SHA256: hash}, key, crop)
		if err != nil {
			return nil, err
		}
		var clothing []int
		for _, panel := range analysis.Panels {
			if panel.Surface == p.Side {
				clothing = panel.Box
			}
		}
		pos, err := json.Marshal(map[string]interface{}{"box": p.Box, "garment_box": clothing, "source_size": []int{width, height}, "side": p.Side, "where": p.Where, "motif": p.Motif, "skipped": skipped})
		if err != nil {
			return nil, err
		}
		panels = append(panels, creative.ExtractionPanel{Asset: asset.ID, Side: p.Side, Region: &db.PrintRegion{Part: p.Part, Position: pos}})
	}
	return panels, nil
}

const extractionPromptVersion = "garment-parts-b10-v1"

func imageDimensions(data []byte) (int, int) {
	config, _, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil {
		return 0, 0
	}
	return config.Width, config.Height
}

func sha256Hex(data []byte) string {
	value := sha256.Sum256(data)
	return hex.EncodeToString(value[:])
}

package httpapi

import (
	"bytes"
	"encoding/json"
	"errors"
	"image"
	"image/color"
	"image/png"
	"math"
	"net/http"
	"strings"
	"testing"

	"github.com/google/uuid"

	"tapams/server/internal/creative"
	"tapams/server/internal/db"
)

func TestBuildPlacementUsesWholeImageNormalizedQuad(t *testing.T) {
	placement, err := buildPlacement(analysisPanel{
		Surface:     "front",
		PanelBBox:   []float64{0, 0, 1, 1},
		GarmentBBox: []float64{0.1, 0.2, 0.5, 0.6},
		PrintBBox:   []float64{0.2, 0.35, 0.25, 0.3},
		Confidence:  0.93,
	}, "single", "front")
	if err != nil {
		t.Fatal(err)
	}
	var value struct {
		Available      bool `json:"available"`
		NormalizedQuad []struct {
			X float64 `json:"x"`
			Y float64 `json:"y"`
		} `json:"normalized_quad"`
		CoordinateSpace string `json:"coordinate_space"`
	}
	if err := json.Unmarshal(placement, &value); err != nil {
		t.Fatal(err)
	}
	if !value.Available || value.CoordinateSpace != "image_normalized" || len(value.NormalizedQuad) != 4 {
		t.Fatalf("定位数据未标记为整图四点坐标: %+v", value)
	}
	want := [4][2]float64{{0.2, 0.35}, {0.45, 0.35}, {0.45, 0.65}, {0.2, 0.65}}
	for index, point := range value.NormalizedQuad {
		if math.Abs(point.X-want[index][0]) > 1e-9 || math.Abs(point.Y-want[index][1]) > 1e-9 {
			t.Fatalf("整图四点坐标计算错误: %+v", value.NormalizedQuad)
		}
	}
}

func TestValidateExtractionAnalysisRequiresTwoPanelsForFrontBack(t *testing.T) {
	value := extractionAnalysis{Layout: "front_back", Panels: []analysisPanel{{
		PanelBBox: []float64{0, 0, 0.5, 1}, GarmentBBox: []float64{0, 0, 1, 1}, Confidence: 0.9,
	}}}
	if err := validateExtractionAnalysis(value); err == nil {
		t.Fatal("正反面分析缺少第二个区域时应拒绝自动拆图")
	}
}

func TestValidateExtractionAnalysisRejectsPrintOutsideGarment(t *testing.T) {
	value := extractionAnalysis{Layout: "single", Panels: []analysisPanel{{
		PanelBBox: []float64{0, 0, 1, 1}, GarmentBBox: []float64{0.2, 0.2, 0.5, 0.5},
		PrintBBox: []float64{0.8, 0.8, 0.1, 0.1}, Confidence: 0.9,
	}}}
	if err := validateExtractionAnalysis(value); err == nil {
		t.Fatal("印花超出衣服区域时应拒绝自动处理")
	}
}

func TestValidateExtractionAnalysisRejectsOverlappingPanelsAndLowConfidence(t *testing.T) {
	base := analysisPanel{GarmentBBox: []float64{0, 0, 1, 1}, PrintBBox: []float64{0.2, 0.2, 0.2, 0.2}}
	value := extractionAnalysis{Layout: "multi_panel", Panels: []analysisPanel{
		{Surface: "front", PanelBBox: []float64{0, 0, 0.7, 1}, GarmentBBox: base.GarmentBBox, PrintBBox: base.PrintBBox, Confidence: 0.9},
		{Surface: "back", PanelBBox: []float64{0.4, 0, 0.6, 1}, GarmentBBox: base.GarmentBBox, PrintBBox: base.PrintBBox, Confidence: 0.9},
	}}
	if err := validateExtractionAnalysis(value); err == nil {
		t.Fatal("明显重叠的展示区域应拒绝")
	}
	value.Panels[1].PanelBBox = []float64{0.7, 0, 0.3, 1}
	value.Panels[1].Confidence = 0.4
	if err := validateExtractionAnalysis(value); err == nil {
		t.Fatal("低置信度区域应拒绝自动处理")
	}
}

func TestNormalizeExtractionImageAlwaysReturnsPNG(t *testing.T) {
	var input bytes.Buffer
	img := image.NewRGBA(image.Rect(0, 0, 4, 3))
	img.Set(1, 1, color.RGBA{R: 255, A: 200})
	if err := png.Encode(&input, img); err != nil {
		t.Fatal(err)
	}
	out, width, height, err := normalizeExtractionImage(input.Bytes())
	if err != nil || width != 4 || height != 3 {
		t.Fatalf("PNG 标准化失败: %d×%d, %v", width, height, err)
	}
	if got := http.DetectContentType(out); got != "image/png" {
		t.Fatalf("标准化结果不是 PNG: %s", got)
	}
}

func TestCropPanelReturnsOnlyRequestedRegion(t *testing.T) {
	input := image.NewRGBA(image.Rect(0, 0, 100, 40))
	for y := 0; y < 40; y++ {
		for x := 0; x < 100; x++ {
			if x < 50 {
				input.Set(x, y, color.RGBA{R: 255, A: 255})
			} else {
				input.Set(x, y, color.RGBA{B: 255, A: 255})
			}
		}
	}
	var encoded bytes.Buffer
	if err := png.Encode(&encoded, input); err != nil {
		t.Fatal(err)
	}
	output, err := cropPanel(encoded.Bytes(), []float64{0.5, 0, 0.5, 1})
	if err != nil {
		t.Fatal(err)
	}
	decoded, _, err := image.Decode(bytes.NewReader(output))
	if err != nil {
		t.Fatal(err)
	}
	if decoded.Bounds().Dx() < 50 || decoded.Bounds().Dy() != 40 {
		t.Fatalf("裁剪尺寸不正确: %v", decoded.Bounds())
	}
	r, g, b, a := decoded.At(decoded.Bounds().Dx()/2, 20).RGBA()
	if r != 0 || g != 0 || b == 0 || a == 0 {
		t.Fatalf("裁剪结果未落在右侧区域: rgba=%d,%d,%d,%d", r, g, b, a)
	}
}

func TestExtractJSONAcceptsCodeFence(t *testing.T) {
	value := extractJSON("```json\n{\"layout\":\"single\"}\n```")
	if value != `{"layout":"single"}` {
		t.Fatalf("代码围栏未去除: %s", value)
	}
}

func TestBuildExtractionStepInputsSplitsFrontBackIntoIndependentSteps(t *testing.T) {
	sourceID := uuid.New()
	refID := uuid.New()
	frontAsset := uuid.New()
	backAsset := uuid.New()
	base := db.CreativeInput{
		Source: &sourceID,
		Label:  "AI 抠图 · 马年短袖",
		Mode:   "front",
		Faces:  []db.CreativeFace{{Side: "front", Asset: uuid.New(), Reference: &refID}},
		Slot:   1,
	}

	// 双面商品应拆成两条独立单面抠图步骤，每条只包含一个面，避免算舟接口拒绝 2 面任务。
	inputs := buildExtractionStepInputs(base, []creative.ExtractionPanel{
		{Side: "front", Asset: frontAsset, Placement: json.RawMessage(`{"available":true}`)},
		{Side: "back", Asset: backAsset, Placement: json.RawMessage(`{"available":true}`)},
	})
	if len(inputs) != 2 {
		t.Fatalf("双面拆图步骤数量不正确: %d", len(inputs))
	}
	if inputs[0].Mode != "front" || len(inputs[0].Faces) != 1 || inputs[0].Faces[0].Side != "front" || inputs[0].Faces[0].Asset != frontAsset || inputs[0].Faces[0].Reference == nil || *inputs[0].Faces[0].Reference != refID || inputs[0].Slot != 1 || inputs[0].Label != "马年短袖 · 正面" {
		t.Fatalf("正面步骤参数异常: %+v", inputs[0])
	}
	if inputs[1].Mode != "back" || len(inputs[1].Faces) != 1 || inputs[1].Faces[0].Side != "back" || inputs[1].Faces[0].Asset != backAsset || inputs[1].Faces[0].Reference == nil || *inputs[1].Faces[0].Reference != refID || inputs[1].Slot != 2 || inputs[1].Label != "马年短袖 · 背面" {
		t.Fatalf("背面步骤参数异常: %+v", inputs[1])
	}

	// 单面商品保持单条步骤，且不追加重复前缀或正/背面后缀。
	single := buildExtractionStepInputs(base, []creative.ExtractionPanel{
		{Side: "front", Asset: frontAsset},
	})
	if len(single) != 1 || single[0].Label != "马年短袖" || single[0].Mode != "front" || len(single[0].Faces) != 1 {
		t.Fatalf("单面步骤参数异常: %+v", single)
	}

	// 边界/失败场景：缺失有效资产 ID 的面板应被忽略，返回空切片。
	empty := buildExtractionStepInputs(base, []creative.ExtractionPanel{{Side: "front", Asset: uuid.Nil}})
	if len(empty) != 0 {
		t.Fatalf("空资产面板不应生成抠图步骤: %+v", empty)
	}
}

func TestSanitizeSourceNameHandlesSpecialCharsAndFallback(t *testing.T) {
	got := sanitizeSourceName("【MyQue】2026: 短袖/长袖\\款\t\n测试", "1734643472780199594")
	if strings.ContainsAny(got, "/\\:\t\n") || !strings.Contains(got, "MyQue") {
		t.Fatalf("特殊字符未正确清洗: %q", got)
	}
	longTitle := strings.Repeat("衣", 300)
	if runes := []rune(sanitizeSourceName(longTitle, "fallback")); len(runes) != 255 {
		t.Fatalf("超长标题未截断至 255 字符: len=%d", len(runes))
	}
	if fallback := sanitizeSourceName(":::///", "1734643472780199594"); fallback != "1734643472780199594" {
		t.Fatalf("空标题未回退商品 ID: %q", fallback)
	}
	if defaultName := sanitizeSourceName("   ", "///"); defaultName != "商品图片" {
		t.Fatalf("全部非法时未回退默认名称: %q", defaultName)
	}
}

func TestRunExtractionAnalysisWithFallbackHandlesSuccessAndAbortedTx(t *testing.T) {
	// 正常流程：主事务成功时不应调用新事务收尾。
	fallbackCalled := false
	err := runExtractionAnalysisWithFallback(
		func() (string, error) { return "", nil },
		func(string) error {
			fallbackCalled = true
			return nil
		},
	)
	if err != nil || fallbackCalled {
		t.Fatalf("正常提交时不应触发失败回退: err=%v fallbackCalled=%v", err, fallbackCalled)
	}

	// 异常流程 1：主事务因 25P02 中止，应保留原始业务错误并开启新事务写入 failed。
	txErr := errors.New("ERROR: current transaction is aborted (SQLSTATE 25P02)")
	var recordedReason string
	err = runExtractionAnalysisWithFallback(
		func() (string, error) {
			return "资产完成审计失败：request_id 不能为空", txErr
		},
		func(reason string) error {
			recordedReason = reason
			return nil
		},
	)
	if !errors.Is(err, txErr) {
		t.Fatalf("应返回主事务错误以便记录告警: %v", err)
	}
	if recordedReason != "资产完成审计失败：request_id 不能为空" {
		t.Fatalf("新事务收尾应优先记录原始失败原因，got=%q", recordedReason)
	}

	// 异常流程 2：未捕获到具体业务原因且新事务收尾也失败时，应回退到事务错误并合并返回。
	promoteErr := errors.New("promote failed")
	freshErr := errors.New("fresh tx failed")
	recordedReason = ""
	err = runExtractionAnalysisWithFallback(
		func() (string, error) { return "", promoteErr },
		func(reason string) error {
			recordedReason = reason
			return freshErr
		},
	)
	if recordedReason != "promote failed" {
		t.Fatalf("无业务原因时应回退到主事务错误文本，got=%q", recordedReason)
	}
	if !errors.Is(err, promoteErr) || !errors.Is(err, freshErr) {
		t.Fatalf("兜底事务失败时应同时保留两个错误: %v", err)
	}
}

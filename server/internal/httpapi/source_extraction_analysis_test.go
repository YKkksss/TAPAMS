package httpapi

import (
	"bytes"
	"encoding/json"
	"image"
	"image/color"
	"image/png"
	"math"
	"net/http"
	"testing"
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

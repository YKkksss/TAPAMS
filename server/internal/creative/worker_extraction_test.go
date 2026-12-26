package creative

import (
	"encoding/json"
	"image"
	"image/color"
	"testing"
)

func TestTransparentBoundsAndPlacementCorrection(t *testing.T) {
	img := image.NewRGBA(image.Rect(0, 0, 10, 8))
	for y := 2; y < 6; y++ {
		for x := 3; x < 8; x++ {
			img.Set(x, y, color.RGBA{R: 255, A: 255})
		}
	}
	bbox, visible, partial := transparentBounds(img)
	if !visible || !partial || bbox != [4]float64{0.3, 0.25, 0.5, 0.5} {
		t.Fatalf("透明边界计算错误: %+v visible=%v partial=%v", bbox, visible, partial)
	}
	placement := correctPlacement(json.RawMessage(`{"placement_binding_id":"x"}`), bbox)
	var value map[string]any
	if err := json.Unmarshal(placement, &value); err != nil {
		t.Fatal(err)
	}
	if value["transparent_bbox"] == nil || value["boundary_correction"] == nil {
		t.Fatalf("未保存边界校正元数据: %s", placement)
	}
}

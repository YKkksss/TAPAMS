package creative

import (
	"image"
	"image/color"
	"testing"
)

func TestTransparentBounds(t *testing.T) {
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
	if bbox != [4]float64{0.3, 0.25, 0.5, 0.5} {
		t.Fatalf("透明边界计算错误: %+v", bbox)
	}
}

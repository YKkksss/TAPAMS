package assets

import (
	"bytes"
	"image"
	"image/color"
	"image/gif"
	"image/png"
	"testing"
)

func validUploadRequest() UploadRequest {
	return UploadRequest{
		Kind:      "print_art",
		MimeType:  "image/png",
		SizeBytes: 1024,
		SHA256:    "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
	}
}

func TestValidateUpload(t *testing.T) {
	tests := []struct {
		name string
		edit func(*UploadRequest)
		want bool
	}{
		{name: "valid", want: true},
		{name: "unknown kind", edit: func(r *UploadRequest) { r.Kind = "unknown" }},
		{name: "zero size", edit: func(r *UploadRequest) { r.SizeBytes = 0 }},
		{name: "over size limit", edit: func(r *UploadRequest) { r.SizeBytes = 64*1024*1024 + 1 }},
		{name: "mime parameters", edit: func(r *UploadRequest) { r.MimeType = "image/png; charset=utf-8" }},
		{name: "short hash", edit: func(r *UploadRequest) { r.SHA256 = "abc" }},
		{name: "non hex hash", edit: func(r *UploadRequest) {
			r.SHA256 = "zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz"
		}},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			req := validUploadRequest()
			if test.edit != nil {
				test.edit(&req)
			}
			err := validateUpload(req)
			if (err == nil) != test.want {
				t.Fatalf("validateUpload() error=%v, want valid=%v", err, test.want)
			}
		})
	}
}

func TestValidateUploadAllowsDeclaredKinds(t *testing.T) {
	for _, kind := range []string{"source", "print_art", "template", "main", "sku", "detail", "archive_template", "archive_export", "manual_evidence"} {
		t.Run(kind, func(t *testing.T) {
			req := validUploadRequest()
			req.Kind = kind
			if err := validateUpload(req); err != nil {
				t.Fatalf("declared kind %q rejected: %v", kind, err)
			}
		})
	}
}

func TestWebpDimensions(t *testing.T) {
	data := make([]byte, 30)
	copy(data[0:4], "RIFF")
	copy(data[8:12], "WEBP")
	copy(data[12:16], "VP8X")
	data[24], data[25], data[26] = 0x1f, 0x03, 0x00 // 800 - 1
	data[27], data[28], data[29] = 0x57, 0x02, 0x00 // 600 - 1
	width, height, ok := webpDimensions(data)
	if !ok || width != 800 || height != 600 {
		t.Fatalf("WebP 尺寸解析错误: %d x %d, ok=%v", width, height, ok)
	}
}

func TestNormalizeImageBytesConvertsGifToPng(t *testing.T) {
	input := &image.Paletted{
		Pix:     []uint8{1},
		Stride:  1,
		Rect:    image.Rect(0, 0, 1, 1),
		Palette: color.Palette{color.Transparent, color.RGBA{R: 220, G: 40, B: 40, A: 255}},
	}
	input.SetColorIndex(0, 0, 1)
	var source bytes.Buffer
	if err := gif.Encode(&source, input, nil); err != nil {
		t.Fatalf("编码 GIF 失败: %v", err)
	}
	out, mimeType, err := normalizeImageBytes(source.Bytes(), "image/gif")
	if err != nil {
		t.Fatalf("GIF 转 PNG 失败: %v", err)
	}
	if mimeType != "image/png" {
		t.Fatalf("转换后的 MIME 类型=%q, want image/png", mimeType)
	}
	if _, err := png.Decode(bytes.NewReader(out)); err != nil {
		t.Fatalf("转换结果不是有效 PNG: %v", err)
	}
}

func TestNormalizeImageBytesRejectsNonImage(t *testing.T) {
	if _, _, err := normalizeImageBytes([]byte("not an image"), "image/avif"); err != ErrInvalidImage {
		t.Fatalf("无效图片错误=%v, want ErrInvalidImage", err)
	}
}

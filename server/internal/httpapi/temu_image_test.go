package httpapi

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"strings"
	"testing"
)

func TestTemuExtractionImageURLResolvesHistoricalSource(t *testing.T) {
	original := "https://img.kwcdn.com/product/fancy/example.jpg?imageView2/2/w/150/q/50/format/avif"
	digest := sha256.Sum256([]byte(original))
	selected := "https://tapams-assets.cn-nb2.rains3.com/org/00000000-0000-0000-0000-000000000000/temu-images/" + hex.EncodeToString(digest[:]) + "?X-Amz-Signature=test"
	item := temuItemView{Payload: json.RawMessage(`{"thumbnail":"` + original + `"}`)}

	got := temuExtractionImageURL(item, selected)
	if got != "https://img.kwcdn.com/product/fancy/example.jpg" {
		t.Fatalf("历史图片没有回溯到可解码原图: %s", got)
	}
}

func TestNormalizeTemuCDNURLRemovesAVIFTransform(t *testing.T) {
	got := normalizeTemuCDNURL("https://img.kwcdn.com/product/open/example.jpeg?imageView2/2/w/150/q/50/format/avif")
	if strings.Contains(got, "format/avif") || got != "https://img.kwcdn.com/product/open/example.jpeg" {
		t.Fatalf("AVIF 变换参数未清理: %s", got)
	}
}

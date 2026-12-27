package httpapi

import (
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"

	"tapams/server/internal/catalog"
)

func TestStyleWriteBodyLimit(t *testing.T) {
	const prefix = `{"attributes":{"product_detail":{"description":"`
	const suffix = `"}}}`
	body := prefix + strings.Repeat("เสื้อยืด", 900) + suffix
	atLimit := prefix + strings.Repeat("a", (5<<20)-len(prefix)-len(suffix)) + suffix
	request := func(data string) *gin.Context {
		c, _ := gin.CreateTestContext(httptest.NewRecorder())
		c.Request = httptest.NewRequest("PUT", "/api/v1/styles/example", strings.NewReader(data))
		c.Request.Header.Set("Content-Type", "application/json")
		return c
	}
	if decodeAssetJSON(request(body), &catalog.StyleWrite{}) == nil {
		t.Fatal("常规素材请求不应放宽原有 16 KiB 限制")
	}
	for _, data := range []string{body, atLimit} {
		var in catalog.StyleWrite
		if err := decodeStyleWrite(request(data), &in); err != nil || len(in.Attributes) == 0 {
			t.Fatalf("未能读取 %d 字节的商品资料: %v", len(data), err)
		}
	}
	for _, data := range []string{atLimit + " ", body + "{}", `{"unknown":true}`} {
		if decodeStyleWrite(request(data), &catalog.StyleWrite{}) == nil {
			t.Fatal("不应接收超限、拼接或包含未知字段的请求")
		}
	}
}

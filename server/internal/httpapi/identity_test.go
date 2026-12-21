package httpapi

import (
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
)

func TestFieldsRequiresExactJSONShape(t *testing.T) {
	gin.SetMode(gin.TestMode)
	for _, tc := range []struct {
		name string
		body string
		typ  string
		ok   bool
	}{
		{"valid charset", "{\"a\":\"ok\"}", "application/json; charset=utf-8", true},
		{"unknown field", "{\"a\":\"ok\",\"b\":\"no\"}", "application/json", false},
		{"duplicate field", "{\"a\":\"ok\",\"a\":\"again\"}", "application/json", false},
		{"trailing value", "{\"a\":\"ok\"} true", "application/json", false},
		{"wrong media", "{\"a\":\"ok\"}", "text/plain", false},
		{"newline", "{\"a\":\"bad\\nvalue\"}", "application/json", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			w := httptest.NewRecorder()
			c, _ := gin.CreateTestContext(w)
			c.Request = httptest.NewRequest("POST", "/", strings.NewReader(tc.body))
			c.Request.Header.Set("Content-Type", tc.typ)
			got := fields(c, map[string]any{"a": new(string)})
			if (got == nil) != tc.ok {
				t.Fatalf("fields()=%v, expected ok=%v", got, tc.ok)
			}
		})
	}
}

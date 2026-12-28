package catalog

import (
	"strings"
	"testing"
)

func TestPartNames(t *testing.T) {
	for _, part := range []string{"", "左胸小标", strings.Repeat("印", 24)} {
		if !validPartName(part) {
			t.Fatal("应支持旧框及有效部位", part)
		}
	}
	for _, part := range []string{" 左胸", "胸\n前", strings.Repeat("印", 25)} {
		if validPartName(part) {
			t.Fatal("应拒绝无效部位", part)
		}
	}
}

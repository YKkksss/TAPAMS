package httpapi

import (
	"strings"
	"testing"

	"github.com/google/uuid"
)

func TestListingTitlePrompt(t *testing.T) {
	l := &titleListing{Style: uuid.New(), Design: uuid.New(), Attributes: []titleAttribute{{"领型", []string{"圆领"}}}, Sizes: []string{"100", "160"}}
	in := generalAIRequest{Listing: l, ImageDataURL: "preview"}
	for _, prompt := range []string{"", "自定义风格"} {
		if err := in.prepareTitle(prompt, "{}"); err != nil || in.ImageDataURL != "preview" || strings.Contains(in.Prompt, l.Style.String()) {
			t.Fatal("未正确保留参考图或隔离内部标识")
		}
		for _, word := range []string{resolvedTitlePrompt(prompt), "圆领", "160", "245", "印花编号"} {
			if !strings.Contains(in.Prompt, word) {
				t.Fatal(word)
			}
		}
	}
	l.Description = strings.Repeat("ก", 12000)
	if in.prepareTitle("", "{}") == nil {
		t.Fatal("应拒绝超长输入")
	}
}

package miaoshou

import (
	"errors"
	"fmt"
	"regexp"
	"strings"
)

// 只保留短错误码和可展示的原因。含链接、签名、凭据或请求体的响应不进入业务回执。
var unsafeCollectText = regexp.MustCompile(`(?i)(https?:|www\.|[?&][\w-]+=|cookie|authorization|bearer|token|secret|app[_ -]?key|password|x-amz|签名|密钥|密码|[{}<>]|[A-Za-z0-9_+/=-]{48,})`)
var collectCode = regexp.MustCompile(`^[a-zA-Z0-9_.-]{1,64}$`)

func cleanCollectText(value string) string {
	value = strings.Join(strings.Fields(value), " ")
	if unsafeCollectText.MatchString(value) {
		return "响应含敏感内容，已隐藏"
	}
	if r := []rune(value); len(r) > 220 {
		return string(r[:220]) + "…"
	}
	return value
}

type CollectError struct {
	Code, Reason string
	Rejected     bool
}

func (e *CollectError) Error() string { return strings.TrimSpace("妙手 " + e.Code + " " + e.Reason) }
func (e *CollectError) Unwrap() error {
	if e.Rejected {
		return ErrRequestRejected
	}
	return ErrUnavailable
}
func collectFailure(result, code, reason string, rejected bool) error {
	code = first(code, result)
	if !collectCode.MatchString(code) || unsafeCollectText.MatchString(code) {
		code = "PROVIDER_ERROR"
	}
	return &CollectError{Code: code, Reason: cleanCollectText(reason), Rejected: rejected}
}
func CollectErrorCode(err error) string {
	var e *CollectError
	if errors.As(err, &e) {
		return e.Code
	}
	return ""
}
func collectHTTPError(status int, reason string) error {
	return collectFailure("", fmt.Sprintf("HTTP_%d", status), reason, status >= 400 && status < 500 && status != 408 && status != 429)
}

func CollectDiagnostic(err error) string {
	if err == nil {
		return "未取得有效回执"
	}
	var provider *CollectError
	if errors.As(err, &provider) {
		return cleanCollectText(err.Error())
	}
	for _, prefix := range []string{"回读", "店铺", "采集箱", "妙手采集箱", "无法确认本次", "缺少采集箱", "图片", "图文", "尺码图", "选色图", "描述为空", "销售规格", "各店", "合并"} {
		if strings.HasPrefix(err.Error(), prefix) {
			return cleanCollectText(err.Error())
		}
	}
	if errors.Is(err, ErrUnavailable) || errors.Is(err, ErrRequestRejected) {
		return cleanCollectText(err.Error())
	}
	return "未获得可确认的结果，请核对该阶段资料"
}

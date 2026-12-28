package miaoshou

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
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
	DetailHint   bool
}

func (e *CollectError) Error() string { return strings.TrimSpace("妙手 " + e.Code + " " + e.Reason) }
func (e *CollectError) Unwrap() error {
	if e.Rejected {
		return ErrRequestRejected
	}
	return ErrUnavailable
}
func collectFailure(result, code, reason string, rejected bool) *CollectError {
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
func HasCollectDetailHint(err error) bool {
	var e *CollectError
	return errors.As(err, &e) && e.DetailHint
}

// 即使 HTTP 出错也保留妙手的业务码。冲突、超时、限流和矛盾回执均不能据此重建。
func collectResponse(status int, data []byte) ([]byte, error) {
	var reply struct {
		Result               string
		Code                 json.RawMessage
		Reason, Message, Msg string
	}
	valid := json.Unmarshal(data, &reply) == nil
	code := rawString(reply.Code)
	failed := strings.EqualFold(reply.Result, "error") || strings.EqualFold(reply.Result, "fail")
	hint := bytes.Contains(bytes.ToLower(data), []byte(`"detailid"`))
	contradiction := hint || strings.EqualFold(reply.Result, "success") || strings.EqualFold(code, "success") || code == "0"
	reason := first(reply.Reason, reply.Message, reply.Msg)
	if status != http.StatusOK {
		rejected := status >= 400 && status < 500 && status != 408 && status != 409 && status != 429 && !contradiction
		httpCode := fmt.Sprintf("HTTP_%d", status)
		if code != "" {
			reason = httpCode + " · " + first(reason, http.StatusText(status))
		}
		e := collectFailure("", first(code, httpCode), first(reason, http.StatusText(status)), rejected)
		e.DetailHint = hint
		return nil, e
	}
	if !valid || failed || !success(reply.Result, code) || strings.EqualFold(reply.Result, "success") && !writeAccepted(reply.Result, code) {
		e := collectFailure(reply.Result, code, first(reason, "未取得有效的业务回执"), valid && failed && !contradiction)
		e.DetailHint = hint
		return nil, e
	}
	// 部分响应以数字 0 表示成功，统一成字符串。其余字段按原始 JSON 保留，避免大整数丢失精度。
	if code == "0" && string(reply.Code) == "0" {
		var fields map[string]json.RawMessage
		if err := json.Unmarshal(data, &fields); err != nil {
			return nil, err
		}
		fields["code"] = json.RawMessage(`"0"`)
		return json.Marshal(fields)
	}
	return data, nil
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

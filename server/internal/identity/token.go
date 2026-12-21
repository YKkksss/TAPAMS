// Package identity 管理预置成员、会话和已登记的桌面设备。
package identity

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"strings"
	"time"

	"github.com/google/uuid"
)

type Key [32]byte

func LoadKey() (Key, error) {
	var key Key
	raw := os.Getenv("TAPAMS_AUTH_KEY")
	if path := os.Getenv("TAPAMS_AUTH_KEY_FILE"); path != "" {
		b, err := os.ReadFile(path)
		if err != nil {
			return key, errors.New("无法读取身份签名密钥文件")
		}
		raw = strings.TrimSpace(string(b))
	}
	b, err := hex.DecodeString(raw)
	if err != nil || len(b) != len(key) || Key(b) == (Key{}) {
		return key, errors.New("需要独立的 32 字节随机身份密钥（64 位十六进制）")
	}
	return Key(b), nil
}

// 签名包含用途；组织标识只能在校验签名之后用于设置事务上下文。
func (k Key) mac(purpose, body string) string {
	h := hmac.New(sha256.New, k[:])
	h.Write([]byte("tapams.v1:" + purpose + ":" + body))
	return base64.RawURLEncoding.EncodeToString(h.Sum(nil))
}
func (k Key) sign(purpose string, value any) string {
	raw, err := json.Marshal(value)
	if err != nil {
		panic("内部凭据编码失败")
	}
	body := base64.RawURLEncoding.EncodeToString(raw)
	return body + "." + k.mac(purpose, body)
}
func (k Key) verify(purpose, token string, value any) bool {
	body, sig, ok := strings.Cut(token, ".")
	if !ok || len(token) > 2048 || !hmac.Equal([]byte(k.mac(purpose, body)), []byte(sig)) {
		return false
	}
	raw, err := base64.RawURLEncoding.DecodeString(body)
	return err == nil && json.Unmarshal(raw, value) == nil
}

type claims struct {
	Org     uuid.UUID
	Session uuid.UUID
	Member  uuid.UUID
	Version int64
	Expires int64
}

// IssueCode 仅供受信任的离线签发程序调用，不暴露 HTTP 签发端点。
func (k Key) IssueCode(org, member uuid.UUID) string {
	return k.sign("login", claims{Org: org, Member: member, Session: uuid.New(), Expires: time.Now().Add(5 * time.Minute).Unix()})
}

func (k Key) parse(kind, token string) (claims, error) {
	var v claims
	if !k.verify(kind, token, &v) || v.Expires <= time.Now().Unix() || v.Org == uuid.Nil || v.Session == uuid.Nil {
		return claims{}, ErrCredential
	}
	return v, nil
}

func digest(raw string) []byte {
	d := sha256.Sum256([]byte(raw))
	return d[:]
}

func (k Key) issue(v claims, account Account) Session {
	refresh := k.sign("refresh", v)
	v.Expires = min(v.Expires, time.Now().Add(15*time.Minute).Unix())
	return Session{Access: k.sign("access", v), Refresh: refresh, Expires: time.Unix(v.Expires, 0).UTC(), Account: account}
}

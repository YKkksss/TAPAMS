package identity

import (
	"encoding/hex"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
)

func testKey() Key {
	b, _ := hex.DecodeString("0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef")
	var key Key
	copy(key[:], b)
	return key
}

func TestLoginCodeIsBoundAndExpires(t *testing.T) {
	key := testKey()
	org := uuid.New()
	member := uuid.New()
	code := key.IssueCode(org, member)
	parsed, err := key.parse("login", code)
	if err != nil {
		t.Fatal(err)
	}
	if parsed.Org != org || parsed.Member != member || parsed.Session == uuid.Nil {
		t.Fatalf("凭据声明不正确: %+v", parsed)
	}
	if _, err := key.parse("access", code); err != ErrCredential {
		t.Fatalf("登录凭据不应当被当作访问令牌: %v", err)
	}
	expired := key.sign("login", claims{
		Org: org, Member: member, Session: uuid.New(), Expires: time.Now().Add(-time.Minute).Unix(),
	})
	if _, err := key.parse("login", expired); err != ErrCredential {
		t.Fatalf("过期凭据未被拒绝: %v", err)
	}
}

func TestTokenSignatureRejectsMutation(t *testing.T) {
	key := testKey()
	code := key.IssueCode(uuid.New(), uuid.New())
	body := []byte(code)
	body[len(body)-1] ^= 1
	if _, err := key.parse("login", string(body)); err != ErrCredential {
		t.Fatalf("篡改后的凭据未被拒绝: %v", err)
	}
}

func TestNewBackgroundScopeInitializesNonEmptyUniqueRequestID(t *testing.T) {
	org := uuid.New()
	member := uuid.New()
	first := NewBackgroundScope(nil, org, member)
	second := NewBackgroundScope(nil, org, member)
	if first.OrganizationID() != org || first.Account().Member != member {
		t.Fatalf("后台作用域组织或成员信息不正确: %+v", first.Account())
	}
	if strings.TrimSpace(first.RequestID()) == "" || !strings.HasPrefix(first.RequestID(), "bg:") {
		t.Fatalf("后台作用域未生成有效的非空 request_id: %q", first.RequestID())
	}
	if first.RequestID() == second.RequestID() {
		t.Fatalf("两次后台作用域不应复用到相同 request_id: %q", first.RequestID())
	}
}

package identity

import (
	"encoding/hex"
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

package identity

import (
	"context"
	"crypto/ed25519"
	"encoding/base64"
	"errors"
	"os"
	"strconv"
	"time"

	"github.com/google/uuid"
)

// 一期每次部署只认一台预置工作站。业务归属只取自服务端，不接受页面指定。
type workstation struct {
	key         ed25519.PublicKey
	org, member uuid.UUID
	code        string
}

type WorkstationProof struct {
	Nonce, Timestamp, Version, Signature string
}

func (s *Service) ConfigureWorkstation() error {
	raw := os.Getenv("TAPAMS_WORKSTATION_PUBLIC_KEY")
	code := os.Getenv("TAPAMS_WORKSTATION_CODE")
	org := os.Getenv("TAPAMS_WORKSTATION_ORG")
	member := os.Getenv("TAPAMS_WORKSTATION_MEMBER")
	if raw == "" && code == "" && org == "" && member == "" {
		return nil
	}
	key, err := base64.RawURLEncoding.DecodeString(raw)
	o, e1 := uuid.Parse(org)
	m, e2 := uuid.Parse(member)
	if err != nil || len(key) != ed25519.PublicKeySize || code == "" || e1 != nil || e2 != nil || o == uuid.Nil || m == uuid.Nil {
		return errors.New("工作站部署参数不完整或无效")
	}
	s.station = &workstation{key: key, org: o, member: m, code: code}
	return nil
}

func (s *Service) WorkstationEnabled() bool { return s.station != nil }

func (w *workstation) verify(in WorkstationProof, now int64) (uuid.UUID, error) {
	id, err := uuid.Parse(in.Nonce)
	ts, terr := strconv.ParseInt(in.Timestamp, 10, 64)
	sig, serr := base64.RawURLEncoding.DecodeString(in.Signature)
	if err != nil || id == uuid.Nil || in.Nonce != id.String() || terr != nil || ts < now-90 || ts > now+90 || serr != nil || len(in.Version) > 80 {
		return uuid.Nil, ErrCredential
	}
	message := "tapams.station.v1\n" + in.Nonce + "\n" + in.Timestamp + "\n" + in.Version
	if !ed25519.Verify(w.key, []byte(message), sig) {
		return uuid.Nil, ErrCredential
	}
	return id, nil
}

func (s *Service) Connect(ctx context.Context, in WorkstationProof, request string) (Session, error) {
	w := s.station
	if w == nil {
		return Session{}, ErrDenied
	}
	id, err := w.verify(in, time.Now().Unix())
	if err != nil {
		return Session{}, err
	}
	// 会话主键复用签名中的随机编号，重放只能命中已有记录，不能再次换取令牌。
	code := s.key.sign("login", claims{Org: w.org, Member: w.member, Session: id, Expires: time.Now().Add(time.Minute).Unix()})
	return s.Login(ctx, Login{Code: code, Organization: w.code, Device: base64.RawURLEncoding.EncodeToString(w.key), Label: "工作台电脑", Version: in.Version}, request)
}

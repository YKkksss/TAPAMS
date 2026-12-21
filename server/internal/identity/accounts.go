package identity

import (
	"context"
	"errors"
	"regexp"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"golang.org/x/crypto/bcrypt"

	"tapams/server/internal/db"
)

var ErrUsername = errors.New("账号已存在")
var usernamePattern = regexp.MustCompile("^[a-zA-Z0-9][a-zA-Z0-9_.-]{2,31}$")

type PasswordLogin struct {
	Username, Password, Device, Version string
}

func (in PasswordLogin) valid() bool {
	_, err := uuid.Parse(in.Device)
	return err == nil && len(in.Device) == 36 && in.Device != uuid.Nil.String() && len(in.Version) > 0 && len(in.Version) <= 64 &&
		usernamePattern.MatchString(in.Username) && utf8.RuneCountInString(in.Password) >= 8 && len(in.Password) <= 72 &&
		strings.TrimSpace(in.Password) != "" && !strings.ContainsAny(in.Password, "\x00\r\n")
}

// 一期自助注册只加入部署时确定的公司，客户端不能指定组织或成员。
func (s *Service) PasswordSession(ctx context.Context, in PasswordLogin, register bool, request string) (Session, error) {
	if !in.valid() {
		return Session{}, ErrInput
	}
	username := strings.ToLower(in.Username)
	var org, member uuid.UUID
	var code string
	var hash []byte
	if register {
		var err error
		hash, err = bcrypt.GenerateFromPassword([]byte(in.Password), bcrypt.DefaultCost)
		if err != nil {
			return Session{}, err
		}
		member = uuid.New()
	} else {
		var row db.FindCredentialsRow
		err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
			q := db.New(tx)
			if err := q.BindLoginName(ctx, username); err != nil {
				return err
			}
			var err error
			row, err = q.FindCredentials(ctx, username)
			return err
		})
		if errors.Is(err, pgx.ErrNoRows) {
			// 不存在的账号也执行相同成本的密码运算。
			_, _ = bcrypt.GenerateFromPassword([]byte(in.Password), bcrypt.DefaultCost)
			return Session{}, ErrCredential
		}
		if err != nil {
			return Session{}, err
		}
		if bcrypt.CompareHashAndPassword(row.PasswordHash, []byte(in.Password)) != nil {
			return Session{}, ErrCredential
		}
		org, member, code = row.OrgID.Bytes, row.MemberID.Bytes, row.Code
	}

	var session Session
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		q := db.New(tx)
		if register {
			company, err := q.CompanyWorkspace(ctx)
			if errors.Is(err, pgx.ErrNoRows) {
				return ErrDenied
			}
			if err != nil {
				return err
			}
			org, code = company.ID.Bytes, company.Code
		}
		if err := q.BindOrganization(ctx, org.String()); err != nil {
			return err
		}
		sc := &Scope{q: q, key: s.key, request: request, token: claims{Org: org, Member: member, Session: uuid.New()}}
		if register {
			user := id(uuid.New())
			if err := q.CreateAccountUser(ctx, db.CreateAccountUserParams{ID: user, AuthSubject: "local:" + uuid.NewString(), DisplayName: in.Username}); err != nil {
				return err
			}
			if err := q.CreateAccountMember(ctx, db.CreateAccountMemberParams{ID: id(member), OrgID: id(org), UserID: user}); err != nil {
				return err
			}
			err := q.CreateCredentials(ctx, db.CreateCredentialsParams{Username: username, PasswordHash: hash, OrgID: id(org), MemberID: id(member)})
			var pgErr *pgconn.PgError
			if errors.As(err, &pgErr) && pgErr.Code == "23505" && pgErr.ConstraintName == "account_credentials_pkey" {
				return ErrUsername
			}
			if err != nil {
				return err
			}
		}
		if err := sc.startSession(ctx, Login{Organization: code, Device: in.Device, Label: "工作台电脑", Version: in.Version}, &session); err != nil {
			return err
		}
		if register {
			return sc.Audit(ctx, "account.register", "member", member, nil)
		}
		return nil
	})
	if err != nil {
		return Session{}, err
	}
	return session, nil
}

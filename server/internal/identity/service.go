package identity

import (
	"context"
	"errors"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"

	"tapams/server/internal/db"
)

var (
	ErrCredential = errors.New("凭据无效或已过期")
	ErrDenied     = errors.New("无操作权限")
	ErrInput      = errors.New("请求参数无效")
	ErrConflict   = errors.New("同一请求键的内容不一致")
)

type Service struct {
	pool    *pgxpool.Pool
	key     Key
	station *workstation
	legacy  bool
}

// NewLegacy 仅用于旧协议隔离回归，生产服务只接受账号密码。
func NewLegacy(pool *pgxpool.Pool, key Key) *Service {
	s := New(pool, key)
	s.legacy = true
	return s
}

func (s *Service) LegacyEnabled() bool { return s != nil && s.legacy }

func (s *Service) ValidAccessSignature(raw string) bool {
	if s == nil {
		return false
	}
	_, err := s.key.parse("access", raw)
	return err == nil
}

func New(pool *pgxpool.Pool, key Key) *Service {
	if key == (Key{}) {
		panic("未配置身份密钥")
	}
	return &Service{pool: pool, key: key}
}

// Pool 返回服务使用的数据库连接池，供后台异步业务在请求结束后继续执行。
// 调用方必须自行绑定 app.org_id，并且只能使用已校验的组织 ID。
func (s *Service) Pool() *pgxpool.Pool { return s.pool }

type Login struct {
	Organization string `json:"organization_code"`
	Code         string `json:"auth_code"`
	Device       string `json:"device_key"`
	Label        string `json:"device_label"`
	Version      string `json:"client_version"`
}

type Account struct {
	Member      uuid.UUID `json:"member_id"`
	Org         uuid.UUID `json:"organization_id"`
	Name        string    `json:"display_name"`
	Role        string    `json:"role"`
	Device      uuid.UUID `json:"device_id"`
	Permissions []string  `json:"permissions"`
}

type Session struct {
	Access  string    `json:"access_token"`
	Refresh string    `json:"refresh_token"`
	Expires time.Time `json:"expires_at"`
	Account Account   `json:"account"`
}

func permissions(role string) []string {
	p := []string{"getMe", "listBatches", "getBatch", "listSteps", "subscribeEvents", "logout", "assetRead", "assetDownload", "listSources", "getSource", "getIntegrationSettings", "listCatalog", "listEchoTikStrategies", "listEchoTikItems", "getEchoTikItem", "listTemuItems", "getTemuItem", "getTemuRun"}
	if role == "operator" || role == "admin" {
		p = append(p, "devicePresence", "assetUpload", "assetComplete", "claimTask", "renewTask", "authorizeSubmission", "returnTask", "cancelBatch", "resumeStep", "retryStep")
		p = append(p, "createSource", "correctSources", "confirmSources")
		p = append(p, "saveIntegrationSettings")
		p = append(p, "manageCatalog")
		p = append(p, "saveEchoTikStrategy", "runEchoTikCollection")
		p = append(p, "saveTemuCollection", "runTemuCollection")
	}
	if role == "admin" {
		p = append(p, "listDevices", "listIntegrations", "listAudit", "listUsage")
	}
	return p
}

func id(v uuid.UUID) pgtype.UUID           { return pgtype.UUID{Bytes: v, Valid: v != uuid.Nil} }
func stamp(t time.Time) pgtype.Timestamptz { return pgtype.Timestamptz{Time: t, Valid: !t.IsZero()} }

// 仅在已校验凭据的事务中使用。处理器在提交成功后才可以返回结果。
type Scope struct {
	q       *db.Queries
	user    Account
	token   claims
	key     Key
	request string
}

// NewBackgroundScope 为服务端持久化后台任务创建组织作用域。
// 调用方必须先在同一数据库事务中绑定组织，不能把它用于用户请求鉴权。
// 自动生成非空请求 ID，满足审计表 app.audit_events.request_id 的非空约束。
func NewBackgroundScope(q *db.Queries, org, member uuid.UUID) *Scope {
	return &Scope{q: q, user: Account{Org: org, Member: member}, request: "bg:" + uuid.NewString()}
}

func (s *Service) within(ctx context.Context, kind, raw, request, op string, fn func(*Scope) error) error {
	v, err := s.key.parse(kind, raw)
	if err != nil {
		return err
	}
	return pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		sc := &Scope{q: db.New(tx), token: v, key: s.key, request: request}
		if err := sc.q.BindOrganization(ctx, v.Org.String()); err != nil {
			return err
		}
		if kind != "login" {
			row, err := sc.q.ActiveSession(ctx, db.ActiveSessionParams{OrgID: id(v.Org), ID: id(v.Session), RowVersion: v.Version})
			if errors.Is(err, pgx.ErrNoRows) {
				return ErrCredential
			}
			if err != nil {
				return err
			}
			if row.MemberID.Bytes != v.Member || v.Expires <= time.Now().Unix() {
				return ErrCredential
			}
			sc.user = Account{Member: row.MemberID.Bytes, Org: v.Org, Device: row.DeviceID.Bytes, Role: row.Role, Name: row.DisplayName, Permissions: permissions(row.Role)}
			if kind == "access" && !slices.Contains(sc.user.Permissions, op) {
				return ErrDenied
			}
		}
		return fn(sc)
	})
}

func (sc *Scope) audit(ctx context.Context, event uuid.UUID, action, entity string, target uuid.UUID, changes []byte) error {
	if changes == nil {
		changes = []byte("{}")
	}
	requestID := strings.TrimSpace(sc.request)
	if requestID == "" {
		requestID = "bg:" + uuid.NewString()
	}
	return sc.q.RecordAudit(ctx, db.RecordAuditParams{ID: id(event), OrgID: id(sc.user.Org), ActorID: id(sc.user.Member), DeviceID: id(sc.user.Device), RequestID: requestID, Action: action, EntityType: entity, EntityID: id(target), Changes: changes})
}

func (s *Service) Login(ctx context.Context, in Login, request string) (Session, error) {
	var result Session
	err := s.within(ctx, "login", in.Code, request, "login", func(sc *Scope) error {
		return sc.startSession(ctx, in, &result)
	})
	if err != nil {
		return Session{}, err
	}
	return result, nil
}

func (sc *Scope) startSession(ctx context.Context, in Login, result *Session) error {
	v := sc.token
	m, err := sc.q.LoginMember(ctx, db.LoginMemberParams{OrgID: id(v.Org), ID: id(v.Member), Code: in.Organization})
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrCredential
	}
	if err != nil {
		return err
	}
	dev, err := sc.q.RegisterDevice(ctx, db.RegisterDeviceParams{ID: id(uuid.New()), OrgID: id(v.Org), DeviceKey: in.Device, Label: in.Label, RegisteredBy: id(v.Member), ClientVersion: in.Version})
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrCredential
	}
	if err != nil {
		return err
	}
	if in.Code != "" && v.Expires <= time.Now().Unix() {
		return ErrCredential
	}
	sc.user = Account{Member: v.Member, Org: v.Org, Device: dev.Bytes, Role: m.Role, Name: m.DisplayName, Permissions: permissions(m.Role)}
	v.Version = 1
	v.Expires = time.Now().Add(7 * 24 * time.Hour).Unix()
	*result = sc.key.issue(v, sc.user)
	_, err = sc.q.StartSession(ctx, db.StartSessionParams{ID: id(v.Session), OrgID: id(v.Org), MemberID: id(v.Member), DeviceID: dev, RefreshDigest: digest(result.Refresh), ExpiresAt: stamp(time.Unix(v.Expires, 0))})
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrCredential
	}
	if err != nil {
		return err
	}
	return sc.audit(ctx, uuid.New(), "login", "session", v.Session, nil)
}

func (s *Service) Refresh(ctx context.Context, raw, request string) (Session, error) {
	var result Session
	err := s.within(ctx, "refresh", raw, request, "refreshSession", func(sc *Scope) error {
		v := sc.token
		v.Version++
		result = s.key.issue(v, sc.user)
		_, err := sc.q.RotateSession(ctx, db.RotateSessionParams{OrgID: id(v.Org), ID: id(v.Session), RowVersion: sc.token.Version, OldDigest: digest(raw), NewDigest: digest(result.Refresh)})
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrCredential
		}
		if err != nil {
			return err
		}
		return sc.audit(ctx, uuid.New(), "refreshSession", "session", v.Session, nil)
	})
	if err != nil {
		return Session{}, err
	}
	return result, nil
}

func (s *Service) Authorized(ctx context.Context, raw, request, op string, fn func(*Scope) error) error {
	return s.within(ctx, "access", raw, request, op, fn)
}

// Authenticate 只校验访问令牌并返回当前账户，不暴露组织 ID 的请求参数覆盖入口。
func (s *Service) Authenticate(ctx context.Context, raw, request string) (Account, error) {
	var account Account
	err := s.within(ctx, "access", raw, request, "getMe", func(sc *Scope) error {
		account = sc.Account()
		return nil
	})
	return account, err
}

func (sc *Scope) Account() Account { return sc.user }

// RequestID 返回当前作用域的审计请求 ID。
func (sc *Scope) RequestID() string { return sc.request }

// OrganizationID 返回当前请求所属组织。调用方只能在 Authorized 回调内使用。
func (sc *Scope) OrganizationID() uuid.UUID { return sc.user.Org }

// Queries 返回当前组织事务中的查询对象。调用方只能在 Authorized 回调内使用，
// 这样业务查询会继承已经绑定的 RLS 组织上下文。
func (sc *Scope) Queries() *db.Queries { return sc.q }

// Audit 写入当前请求的审计事件。
func (sc *Scope) Audit(ctx context.Context, action, entity string, target uuid.UUID, changes []byte) error {
	return sc.audit(ctx, uuid.New(), action, entity, target, changes)
}

func (sc *Scope) Logout(ctx context.Context) error {
	v := sc.token
	_, err := sc.q.RevokeSession(ctx, db.RevokeSessionParams{OrgID: id(v.Org), ID: id(v.Session), RowVersion: v.Version})
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrCredential
	}
	if err != nil {
		return err
	}
	return sc.audit(ctx, uuid.New(), "logout", "session", v.Session, nil)
}

// 任务分页游标限定组织及原筛选条件，不能用作其他类型的令牌。
func (sc *Scope) TaskCursor(filter string, at time.Time, target uuid.UUID) string {
	return sc.key.sign("task-page:"+sc.user.Org.String()+":"+filter, position{Time: at, ID: target})
}
func (sc *Scope) ReadTaskCursor(filter, raw string) (time.Time, uuid.UUID, error) {
	var p position
	if raw != "" && !sc.key.verify("task-page:"+sc.user.Org.String()+":"+filter, raw, &p) {
		return time.Time{}, uuid.Nil, ErrInput
	}
	return p.Time, p.ID, nil
}

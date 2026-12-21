package identity

import (
	"context"
	"encoding/json"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
	"tapams/server/internal/db"
)

type Filter struct {
	Limit                     int32
	Cursor                    string
	Provider, Metric, Request string
	Entity                    uuid.UUID
	From, To                  time.Time
}
type Page struct {
	Items []any  `json:"items"`
	Next  string `json:"next_cursor,omitempty"`
}
type position struct {
	Time time.Time
	ID   uuid.UUID
}

func utc(t pgtype.Timestamptz) *time.Time {
	if !t.Valid {
		return nil
	}
	v := t.Time.UTC()
	return &v
}

type integration struct {
	ID       uuid.UUID  `json:"id"`
	Provider string     `json:"provider"`
	Label    string     `json:"label"`
	State    string     `json:"state"`
	Expires  *time.Time `json:"expires_at,omitempty"`
}
type auditEvent struct {
	ID         uuid.UUID  `json:"id"`
	Actor      *uuid.UUID `json:"actor_id,omitempty"`
	ActorName  string     `json:"actor_name,omitempty"`
	Request    string     `json:"request_id"`
	Action     string     `json:"action"`
	EntityType string     `json:"entity_type"`
	Entity     uuid.UUID  `json:"entity_id"`
	At         time.Time  `json:"occurred_at"`
}
type usage struct {
	ID       uuid.UUID `json:"id"`
	Metric   string    `json:"metric"`
	Quantity string    `json:"quantity"`
	Unit     string    `json:"unit"`
	Amount   string    `json:"amount,omitempty"`
	Currency string    `json:"currency,omitempty"`
	At       time.Time `json:"occurred_at"`
}

func (sc *Scope) List(ctx context.Context, op string, f Filter) (Page, error) {
	if sc.user.Role != "admin" {
		return Page{}, ErrDenied
	}
	var pos position
	cursor := f.Cursor
	f.Cursor = ""
	params, _ := json.Marshal(f)
	purpose := "page:" + sc.user.Org.String() + ":" + op + ":" + string(params)
	if cursor != "" && !sc.key.verify(purpose, cursor, &pos) {
		return Page{}, ErrInput
	}
	org, t, last, n := id(sc.user.Org), stamp(pos.Time), id(pos.ID), f.Limit+1
	page := Page{Items: []any{}}
	add := func(at time.Time, itemID uuid.UUID, value any) {
		if len(page.Items) == int(f.Limit) {
			page.Next = sc.key.sign(purpose, pos)
			return
		}
		page.Items = append(page.Items, value)
		pos = position{Time: at.UTC(), ID: itemID}
	}
	switch op {
	case "listDevices":
		rows, err := sc.q.ListDevices(ctx, db.ListDevicesParams{OrgID: org, BeforeTime: t, BeforeID: last, PageSize: n})
		if err != nil {
			return Page{}, err
		}
		for _, r := range rows {
			add(r.CreatedAt.Time, r.ID.Bytes, Device{ID: r.ID.Bytes, Label: r.Label, Presence: Presence{ClientVersion: r.ClientVersion, Capabilities: r.Capabilities}, State: r.State, LastSeen: utc(r.LastSeenAt), Version: r.RowVersion})
		}
	case "listIntegrations":
		rows, err := sc.q.ListIntegrations(ctx, db.ListIntegrationsParams{OrgID: org, BeforeTime: t, BeforeID: last, PageSize: n, Provider: f.Provider})
		if err != nil {
			return Page{}, err
		}
		for _, r := range rows {
			uid := uuid.UUID(r.ID.Bytes)
			add(r.CreatedAt.Time, uid, integration{ID: uid, Provider: r.Provider, Label: r.Provider, State: r.State, Expires: utc(r.ExpiresAt)})
		}
	case "listAudit":
		rows, err := sc.q.ListAudit(ctx, db.ListAuditParams{OrgID: org, BeforeTime: t, BeforeID: last, PageSize: n, StartTime: stamp(f.From), EndTime: stamp(f.To), Entity: id(f.Entity), Request: f.Request})
		if err != nil {
			return Page{}, err
		}
		for _, r := range rows {
			event := auditEvent{ID: r.ID.Bytes, Request: r.RequestID, Action: r.Action, EntityType: r.EntityType, Entity: r.EntityID.Bytes, At: r.OccurredAt.Time.UTC()}
			if r.ActorID.Valid {
				actor := uuid.UUID(r.ActorID.Bytes)
				event.Actor = &actor
				event.ActorName = r.ActorName
			}
			add(event.At, event.ID, event)
		}
	case "listUsage":
		rows, err := sc.q.ListUsage(ctx, db.ListUsageParams{OrgID: org, BeforeTime: t, BeforeID: last, PageSize: n, StartTime: stamp(f.From), EndTime: stamp(f.To), Metric: f.Metric})
		if err != nil {
			return Page{}, err
		}
		for _, r := range rows {
			add(r.OccurredAt.Time, r.ID.Bytes, usage{ID: r.ID.Bytes, Metric: r.Metric, Quantity: r.Quantity, Unit: r.Unit, Amount: r.Amount, Currency: r.Currency, At: r.OccurredAt.Time.UTC()})
		}
	default:
		return Page{}, ErrDenied
	}
	return page, nil
}

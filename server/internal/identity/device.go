package identity

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"slices"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"tapams/server/internal/db"
)

type Presence struct {
	ClientVersion string   `json:"client_version"`
	Capabilities  []string `json:"capabilities"`
}

type Device struct {
	ID    uuid.UUID `json:"id"`
	Label string    `json:"label"`
	Presence
	State    string     `json:"state"`
	LastSeen *time.Time `json:"last_seen_at,omitempty"`
	Version  int64      `json:"row_version"`
}

type receipt struct {
	Digest []byte `json:"digest"`
	Device Device `json:"device"`
}

func (sc *Scope) Heartbeat(ctx context.Context, in Presence, key uuid.UUID) (Device, error) {
	if in.Capabilities == nil || len(in.Capabilities) > 5 {
		return Device{}, ErrInput
	}
	slices.Sort(in.Capabilities)
	for i, capability := range in.Capabilities {
		switch capability {
		case "browser_read", "browser_submit", "extract", "compose", "recognize_text":
		default:
			return Device{}, ErrInput
		}
		if i > 0 && in.Capabilities[i-1] == capability {
			return Device{}, ErrInput
		}
	}
	u := sc.user
	version, err := sc.q.LockDevice(ctx, db.LockDeviceParams{OrgID: id(u.Org), ID: id(u.Device), RegisteredBy: id(u.Member)})
	if errors.Is(err, pgx.ErrNoRows) {
		return Device{}, ErrDenied
	}
	if err != nil {
		return Device{}, err
	}
	// 心跳不要求请求键。带键时在设备行锁内核对原回执，避免重试刷新在线时间。
	var event uuid.UUID
	var changes []byte
	var hash []byte
	if key != uuid.Nil {
		event = uuid.NewHash(sha256.New(), u.Org, []byte("devicePresence:"+u.Member.String()+":"+u.Device.String()+":"+key.String()), 8)
		payload, _ := json.Marshal(in)
		hash = digest(string(payload))
		data, err := sc.q.PreviousHeartbeat(ctx, db.PreviousHeartbeatParams{OrgID: id(u.Org), ID: id(event), ActorID: id(u.Member), DeviceID: id(u.Device)})
		if err == nil {
			var old receipt
			if err := json.Unmarshal(data, &old); err != nil {
				return Device{}, err
			}
			if !slices.Equal(hash, old.Digest) {
				return Device{}, ErrConflict
			}
			return old.Device, nil
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return Device{}, err
		}
	}
	row, err := sc.q.Heartbeat(ctx, db.HeartbeatParams{Capabilities: in.Capabilities, ClientVersion: in.ClientVersion, OrgID: id(u.Org), ID: id(u.Device), RowVersion: version})
	if err != nil {
		return Device{}, err
	}
	result := Device{ID: u.Device, Label: row.Label, State: row.State, Presence: in, Version: row.RowVersion, LastSeen: utc(row.LastSeenAt)}
	if key == uuid.Nil {
		return result, nil
	}
	changes, err = json.Marshal(receipt{Digest: hash, Device: result})
	if err != nil {
		return Device{}, err
	}
	return result, sc.audit(ctx, event, "devicePresence", "device", u.Device, changes)
}

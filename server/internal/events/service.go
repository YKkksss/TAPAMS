// Package events 提供组织隔离的任务事件写入和 SSE 断线补发。
package events

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"tapams/server/internal/identity"

	"github.com/jackc/pgx/v5/pgtype"

	"tapams/server/internal/db"
)

const (
	defaultBatchSize = 100
	pollInterval     = time.Second
	heartbeatEvery   = 15 * time.Second
)

type Service struct{ auth *identity.Service }

func New(auth *identity.Service) *Service { return &Service{auth: auth} }

// 每次只在短事务里读取一页并复核会话，写入慢客户端时不占用数据库连接。
func (s *Service) Stream(ctx context.Context, w http.ResponseWriter, token, request string, after int64) error {
	poll := time.NewTicker(pollInterval)
	defer poll.Stop()
	heartbeat := time.NewTicker(heartbeatEvery)
	defer heartbeat.Stop()
	ctl := http.NewResponseController(w)
	started := false
	for {
		var items []db.ListTaskEventsAfterRow
		reset := false
		read, cancel := context.WithTimeout(ctx, 5*time.Second)
		err := s.auth.Authorized(read, token, request, "subscribeEvents", func(sc *identity.Scope) error {
			a := sc.Account()
			org := pgtype.UUID{Bytes: a.Org, Valid: true}
			if !started && after != 0 {
				known, err := sc.Queries().KnownTaskCursor(read, db.KnownTaskCursorParams{OrgID: org, SequenceID: after})
				if err != nil {
					return err
				}
				if !known {
					reset = true
					after = 0
				}
			}
			var err error
			items, err = sc.Queries().ListTaskEventsAfter(read, db.ListTaskEventsAfterParams{OrgID: org, SequenceID: after, PageSize: defaultBatchSize, DeviceID: pgtype.UUID{Bytes: a.Device, Valid: true}, CanClaim: slices.Contains(a.Permissions, "claimTask")})
			return err
		})
		cancel()
		if err != nil {
			return err
		}
		if !started {
			w.Header().Set("Content-Type", "text/event-stream")
			w.Header().Set("Cache-Control", "no-store")
			w.Header().Set("X-Accel-Buffering", "no")
		}
		if !started || len(items) > 0 {
			_ = ctl.SetWriteDeadline(time.Now().Add(25 * time.Second))
			if reset {
				if _, err = fmt.Fprint(w, "id:\nevent: snapshot.required\ndata: {\"reason\":\"history_unavailable\"}\n\n"); err != nil {
					return err
				}
			}
			for _, e := range items {
				if strings.ContainsAny(e.EventType, "\r\n") {
					return errors.New("非法事件名称")
				}
				if _, err = fmt.Fprintf(w, "id: evt-%d\nevent: %s\ndata: %s\n\n", e.SequenceID, e.EventType, e.Payload); err != nil {
					return err
				}
				after = e.SequenceID
			}
			if err = ctl.Flush(); err != nil {
				return err
			}
			started = true
		}
		if len(items) == defaultBatchSize {
			continue
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-poll.C:
		case <-heartbeat.C:
			_ = ctl.SetWriteDeadline(time.Now().Add(25 * time.Second))
			if _, err = fmt.Fprint(w, ": ping\n\n"); err != nil {
				return err
			}
			if err = ctl.Flush(); err != nil {
				return err
			}
		}
	}
}

func ParseLastEventID(raw string) (int64, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return 0, nil
	}
	raw = strings.TrimPrefix(raw, "evt-")
	value, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || value < 0 || strings.HasPrefix(raw, "+") {
		return 0, errors.New("Last-Event-ID 无效")
	}
	return value, nil
}

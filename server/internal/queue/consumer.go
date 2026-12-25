package queue

import (
	"context"
	"encoding/json"
	"errors"

	"github.com/google/uuid"
	"github.com/hibiken/asynq"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
	"tapams/server/internal/db"
)

// 仅限同一事务内的数据库工作。外部调用必须另行登记意图、执行及对账。
type Handler func(context.Context, *db.Queries, db.DispatchStepRow, pgtype.UUID) error
type Consumer struct {
	Pool     *pgxpool.Pool
	Handlers map[string]Handler
}

func within(ctx context.Context, pool *pgxpool.Pool, org pgtype.UUID, fn func(*db.Queries) error) error {
	return pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
		q := db.New(tx)
		id := uuid.UUID(org.Bytes).String()
		if err := q.BindOrganization(ctx, id); err != nil {
			return err
		}
		if err := q.LockRuntime(ctx, id); err != nil {
			return err
		}
		return fn(q)
	})
}

func (c Consumer) Process(ctx context.Context, t *asynq.Task) error {
	var e Envelope
	if json.Unmarshal(t.Payload(), &e) != nil {
		return asynq.SkipRetry
	}
	org, err := uuid.Parse(e.OrgID)
	if err != nil || org == uuid.Nil {
		return asynq.SkipRetry
	}
	id, err := uuid.Parse(e.EventID)
	if err != nil || id == uuid.Nil {
		return asynq.SkipRetry
	}
	o := uuidParam(org)
	return within(ctx, c.Pool, o, func(q *db.Queries) error {
		event, err := q.TakeDelivery(ctx, db.TakeDeliveryParams{OrgID: o, ID: uuidParam(id)})
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		if event.Kind != e.Kind || event.EventKey != e.EventKey || uuid.UUID(event.StepID.Bytes).String() != e.StepID {
			return asynq.SkipRetry
		}
		step, err := q.DispatchStep(ctx, db.DispatchStepParams{OrgID: o, ID: event.StepID})
		if err != nil {
			return err
		}
		var v struct {
			Version int64 `json:"row_version"`
		}
		if err = json.Unmarshal(event.Payload, &v); err != nil {
			return err
		}
		if step.State != "queued" || v.Version != 0 && v.Version != step.RowVersion {
			return nil
		}
		if step.Executor == "local" {
			return q.SignalDevice(ctx, db.SignalDeviceParams{OrgID: o, StepID: event.StepID, Capability: step.RequiredCapability.String})
		}
		if step.Executor != "cloud" {
			return nil
		}
		handle := c.Handlers[step.Kind]
		state, progress, reason := "succeeded", int32(100), pgtype.Text{}
		no, err := q.NextTaskAttemptNo(ctx, db.NextTaskAttemptNoParams{OrgID: o, StepID: event.StepID})
		if err != nil {
			return err
		}
		if handle == nil {
			state, progress, reason = "failed", 0, pgtype.Text{String: "云端步骤未注册处理器", Valid: true}
		} else if err = handle(ctx, q, step, event.StepID); err != nil {
			return err
		}
		if err = q.RecordCloudAttempt(ctx, db.RecordCloudAttemptParams{ID: uuidParam(uuid.New()), OrgID: o, StepID: event.StepID, AttemptNo: int64(no), WorkerKey: pgtype.Text{String: taskID(uuidParam(id)), Valid: true}, LeaseDigest: id[:], State: state}); err != nil {
			return err
		}
		n, err := q.CompleteCloudStep(ctx, db.CompleteCloudStepParams{OrgID: o, ID: event.StepID, State: state, Progress: progress, LastError: reason})
		if err != nil {
			return err
		}
		if n != 1 {
			return errors.New("云端步骤版本已变化")
		}
		if state == "succeeded" {
			if err = q.ReleaseDependencies(ctx, db.ReleaseDependenciesParams{OrgID: o, BatchID: step.BatchID, RequiresStepID: event.StepID}); err != nil {
				return err
			}
		}
		_, err = q.RefreshBatch(ctx, db.RefreshBatchParams{OrgID: o, ID: step.BatchID})
		return err
	})
}

// 恢复不依赖 Redis。本机执行权过期后只能重新领取；已授权提交的尝试只能核对。
func Recover(ctx context.Context, pool *pgxpool.Pool) error {
	orgs, err := db.New(pool).RuntimeOrganizations(ctx)
	if err != nil {
		return err
	}
	var first error
	for _, org := range orgs {
		err := within(ctx, pool, org, func(q *db.Queries) error {
			if err := q.RepairCompletedInspectionBatches(ctx, org); err != nil {
				return err
			}
			if err := q.RepairOutbox(ctx, org); err != nil {
				return err
			}
			rows, err := q.ExpiredLeases(ctx, org)
			if err != nil {
				return err
			}
			for _, a := range rows {
				if err = q.ExpireTaskAttempt(ctx, db.ExpireTaskAttemptParams{OrgID: org, ID: a.ID}); err != nil {
					return err
				}
				state, reason := "waiting_device", "设备租约已过期"
				if a.Permitted {
					state, reason = "uncertain", "已发放提交许可，需核对外部结果"
					if _, err = q.RecordBrowserOutcome(ctx, db.RecordBrowserOutcomeParams{OrgID: org, AttemptID: a.ID, NewState: "uncertain", CallState: "uncertain"}); err != nil {
						return err
					}
				}
				if err = q.RecoverLocalStep(ctx, db.RecoverLocalStepParams{OrgID: org, ID: a.StepID, State: state, LastError: pgtype.Text{String: reason, Valid: true}}); err != nil {
					return err
				}
				if _, err = q.RefreshBatch(ctx, db.RefreshBatchParams{OrgID: org, ID: a.BatchID}); err != nil {
					return err
				}
			}
			return nil
		})
		if err != nil && first == nil {
			first = err
		}
	}
	return first
}

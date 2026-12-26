package tasks

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"tapams/server/internal/db"
	"tapams/server/internal/identity"
)

var (
	ErrVersion      = errors.New("版本已变更")
	ErrPrecondition = errors.New("缺少资源版本")
	ErrMissing      = errors.New("任务不存在")
)

type Filter struct {
	Kind, State, Executor, Cursor string
	Limit                         int32
}
type Counts struct {
	Total     int64 `json:"total"`
	Succeeded int64 `json:"succeeded"`
	Failed    int64 `json:"failed"`
	Pending   int64 `json:"pending"`
	Uncertain int64 `json:"uncertain"`
	Cancelled int64 `json:"cancelled"`
	// 保留未完成步骤的细分状态，任务列表可以区分“正在执行”和“等待人工”。
	Queued          int64 `json:"queued"`
	Running         int64 `json:"running"`
	WaitingHuman    int64 `json:"waiting_human"`
	WaitingDevice   int64 `json:"waiting_device"`
	WaitingExternal int64 `json:"waiting_external"`
	Blocked         int64 `json:"blocked"`
}
type Batch struct {
	ID           uuid.UUID  `json:"id"`
	Kind         string     `json:"kind"`
	State        string     `json:"state"`
	Mode         string     `json:"mode,omitempty"`
	Steps        Counts     `json:"step_counts"`
	Publications Counts     `json:"publication_counts"`
	Created      time.Time  `json:"created_at"`
	Finished     *time.Time `json:"finished_at,omitempty"`
	Version      int64      `json:"row_version"`
}

func counts(data []byte) Counts {
	var states map[string]int64
	if len(data) > 0 {
		_ = json.Unmarshal(data, &states)
	}
	c := Counts{
		Succeeded:       states["succeeded"] + states["published"],
		Failed:          states["failed"],
		Uncertain:       states["uncertain"],
		Cancelled:       states["cancelled"],
		Queued:          states["queued"],
		Running:         states["running"],
		WaitingHuman:    states["waiting_human"],
		WaitingDevice:   states["waiting_device"],
		WaitingExternal: states["waiting_external"],
		Blocked:         states["blocked"],
	}
	for _, n := range states {
		c.Total += n
	}
	c.Pending = c.Total - c.Succeeded - c.Failed - c.Uncertain - c.Cancelled
	return c
}
func snapshot(row db.StepSnapshotsRow, sc *identity.Scope) Step {
	actions := []string{}
	if row.Safe && slices.Contains(sc.Account().Permissions, "retryStep") {
		switch row.State {
		case "failed":
			actions = append(actions, "retry")
		case "waiting_device", "blocked":
			actions = append(actions, "resume")
		}
	}
	return Step{ID: row.ID.Bytes, BatchID: row.BatchID.Bytes, Kind: row.Kind, Executor: row.Executor, State: row.State, Generation: row.Generation, Progress: row.Progress, LastError: row.LastError.String, AllowedActions: actions, RowVersion: row.RowVersion}
}
func Read(ctx context.Context, sc *identity.Scope, op string, id uuid.UUID, f Filter) (any, error) {
	org := uuidParam(sc.OrganizationID())
	target := uuidParam(id)
	filter := op + ":" + id.String() + ":" + f.State + ":" + f.Kind + ":" + f.Executor
	at, last, err := sc.ReadTaskCursor(filter, f.Cursor)
	if err != nil {
		return nil, err
	}
	before := pgtype.Timestamptz{Time: at, Valid: !at.IsZero()}
	page := identity.Page{Items: []any{}}
	if op == "listSteps" {
		if _, err := sc.Queries().GetBatchVersion(ctx, db.GetBatchVersionParams{OrgID: org, ID: target}); err != nil {
			return nil, missing(err)
		}
		rows, err := sc.Queries().StepSnapshots(ctx, db.StepSnapshotsParams{OrgID: org, BatchID: target, Executor: f.Executor, State: f.State, BeforeAt: before, BeforeID: uuidParam(last), PageSize: f.Limit + 1})
		if err != nil {
			return nil, err
		}
		for i, row := range rows {
			if i == int(f.Limit) {
				prev := rows[i-1]
				page.Next = sc.TaskCursor(filter, prev.CreatedAt.Time, prev.ID.Bytes)
				break
			}
			page.Items = append(page.Items, snapshot(row, sc))
		}
		return page, nil
	}
	rows, err := sc.Queries().BatchSnapshots(ctx, db.BatchSnapshotsParams{OrgID: org, Target: target, Kind: f.Kind, State: f.State, BeforeAt: before, BeforeID: uuidParam(last), PageSize: f.Limit + 1})
	if err != nil {
		return nil, err
	}
	for i, row := range rows {
		if i == int(f.Limit) {
			prev := rows[i-1]
			page.Next = sc.TaskCursor(filter, prev.CreatedAt.Time, prev.ID.Bytes)
			break
		}
		b := Batch{ID: row.ID.Bytes, Kind: row.Kind, Mode: row.Mode, State: row.State, Created: row.CreatedAt.Time.UTC(), Version: row.RowVersion, Steps: counts(row.Steps), Publications: counts(row.Publications)}
		if row.FinishedAt.Valid {
			t := row.FinishedAt.Time.UTC()
			b.Finished = &t
		}
		if op == "getBatch" {
			return b, nil
		}
		page.Items = append(page.Items, b)
	}
	if op == "getBatch" {
		return nil, ErrMissing
	}
	return page, nil
}
func missing(err error) error {
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrMissing
	}
	return err
}

type Command struct {
	Operation string
	ID, Key   uuid.UUID
	Version   int64
	Reason    string
}
type Receipt struct {
	BatchID    uuid.UUID `json:"batch_id"`
	ResourceID uuid.UUID `json:"resource_id"`
	State      string    `json:"state"`
}

func Execute(ctx context.Context, sc *identity.Scope, c Command) (Receipt, error) {
	var out Receipt
	q, org := sc.Queries(), uuidParam(sc.OrganizationID())
	key, target := uuidParam(c.Key), uuidParam(c.ID)
	hash := hashJSON([]any{sc.Account().Member, c})
	if err := q.LockRuntime(ctx, sc.OrganizationID().String()); err != nil {
		return out, err
	}
	n, err := q.ReserveCommand(ctx, db.ReserveCommandParams{OrgID: org, RequestKey: key, RequestHash: hash})
	if err != nil {
		return out, err
	}
	// 重放先查原回执，不能拿操作后的版本去否定原请求。
	if n == 0 {
		old, err := q.PreviousCommand(ctx, db.PreviousCommandParams{OrgID: org, RequestKey: key})
		if err != nil {
			return out, err
		}
		if !equal(old.RequestHash, hash) {
			return out, identity.ErrConflict
		}
		err = json.Unmarshal(old.Receipt, &out)
		return out, err
	}
	batch, entity := target, "batch"
	if c.Operation == "cancelBatch" {
		locked, err := q.LockBatch(ctx, db.LockBatchParams{OrgID: org, ID: batch})
		if err != nil {
			return out, missing(err)
		}
		if locked.RowVersion != c.Version {
			return out, ErrVersion
		}
		if locked.State != "created" && locked.State != "running" {
			return out, ErrConflict
		}
		ids, err := q.CancelUnstarted(ctx, db.CancelUnstartedParams{OrgID: org, BatchID: batch})
		if err != nil {
			return out, err
		}
		if len(ids) == 0 {
			return out, ErrConflict
		}
		if err = q.CancelPublications(ctx, db.CancelPublicationsParams{OrgID: org, Column2: ids}); err != nil {
			return out, err
		}
	} else {
		entity = "step"
		batch, err = q.LockStep(ctx, db.LockStepParams{OrgID: org, ID: target})
		if err != nil {
			return out, missing(err)
		}
		step, err := readStep(ctx, sc, batch, target)
		if err != nil {
			return out, err
		}
		if step.RowVersion != c.Version {
			return out, ErrVersion
		}
		action := map[string]string{"resumeStep": "resume", "retryStep": "retry"}[c.Operation]
		if !slices.Contains(step.AllowedActions, action) {
			return out, ErrConflict
		}
		if step.Kind == "generate" && step.Executor == "cloud" && action == "retry" {
			// 创作步骤由 creative.RunQueue 领取 waiting_external；不能重置为 queued，
			// 否则会被通用 Outbox 消费者判定为未注册云处理器。
			err = q.CreativeControl(ctx, sc.OrganizationID(), uuid.UUID(batch.Bytes), true)
			n = 1
		} else if step.Kind == "extract" && step.Executor == "cloud" && action == "retry" {
			// 抠图前置分析步骤由 API 进程领取 waiting_external；同样不能重置为 queued 进入 Outbox。
			n, err = q.RetryExtractionAnalysis(ctx, sc.OrganizationID(), uuid.UUID(target.Bytes), c.Version)
		} else {
			n, err = q.RequeueStep(ctx, db.RequeueStepParams{OrgID: org, ID: target, RowVersion: c.Version})
		}
		if err != nil {
			return out, err
		}
		if n != 1 {
			return out, ErrVersion
		}
	}
	state, err := q.RefreshBatch(ctx, db.RefreshBatchParams{OrgID: org, ID: batch})
	if err != nil {
		return out, err
	}
	out = Receipt{BatchID: batch.Bytes, ResourceID: c.ID, State: state}
	raw, _ := json.Marshal(out)
	if err = q.CompleteCommand(ctx, db.CompleteCommandParams{OrgID: org, RequestKey: key, Receipt: raw}); err != nil {
		return out, err
	}
	changes, _ := json.Marshal(map[string]any{"reason": c.Reason, "version": c.Version})
	return out, sc.Audit(ctx, c.Operation, entity, c.ID, changes)
}
func readStep(ctx context.Context, sc *identity.Scope, batch, target pgtype.UUID) (Step, error) {
	rows, err := sc.Queries().StepSnapshots(ctx, db.StepSnapshotsParams{OrgID: uuidParam(sc.OrganizationID()), BatchID: batch, Target: target, PageSize: 1})
	if err != nil {
		return Step{}, err
	}
	if len(rows) == 0 {
		return Step{}, ErrMissing
	}
	return snapshot(rows[0], sc), nil
}

package httpapi

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/redis/go-redis/v9"

	"tapams/server/internal/assets"
	"tapams/server/internal/db"
	"tapams/server/internal/identity"
	m "tapams/server/internal/miaoshou"
)

type collectSubmission struct {
	Groups  [][]db.DraftTarget `json:"groups"`
	Confirm bool               `json:"confirm"`
	Publish bool               `json:"publish"`
}

func (in collectSubmission) valid() bool {
	if !in.Confirm || len(in.Groups) < 1 || len(in.Groups) > 100 {
		return false
	}
	seen := map[uuid.UUID]bool{}
	total := 0
	for _, targets := range in.Groups {
		total += len(targets)
		if len(targets) == 0 || total > 1000 || seen[targets[0].Draft] {
			return false
		}
		seen[targets[0].Draft] = true
		check := collectInput{Confirm: true}
		if len(targets) == 1 {
			check.Target = &targets[0]
		} else {
			check.Targets = targets
		}
		if _, ok := check.selected(); !ok {
			return false
		}
	}
	return true
}

func registerCollectJobs(r *gin.Engine, service *identity.Service) {
	r.POST("/api/v1/publication-drafts/collect-jobs", func(c *gin.Context) {
		var in collectSubmission
		if decodeLimitedJSON(c, &in, 4<<20) != nil || !in.valid() {
			fail(c, 400, "INVALID_ARGUMENT", "请确认每份稿件的预检版本、店铺和上架选项", "correct")
			return
		}
		ctx, cancel := context.WithTimeout(c.Request.Context(), 15*time.Second)
		defer cancel()
		_, token, _ := strings.Cut(c.GetHeader("Authorization"), " ")
		jobs := make([]uuid.UUID, 0, len(in.Groups))
		err := service.Authorized(ctx, token, c.Writer.Header().Get("X-Request-ID"), "authorizeSubmission", func(sc *identity.Scope) error {
			org := sc.OrganizationID()
			shops, err := sc.Queries().ListShops(ctx, org, "", false)
			if err != nil {
				return err
			}
			allowed := map[uuid.UUID]bool{}
			for _, s := range shops {
				allowed[s.ID] = true
			}
			for _, group := range in.Groups {
				job := uuid.New()
				for i, t := range group {
					if !allowed[t.Shop] {
						return identity.ErrInput
					}
					raw, err := json.Marshal(db.CollectReservation{DraftTarget: t, Actor: sc.Account().Member, Job: job, Position: i, Size: len(group), Publish: in.Publish})
					if err != nil {
						return err
					}
					sum := sha256.Sum256(raw)
					_, used, err := sc.Queries().BeginCollectBoxItem(ctx, org, sc.Account().Member, t.Draft, t.Shop, "single:"+t.Draft.String()+":"+t.Shop.String(), sum[:], raw)
					if err != nil {
						return err
					}
					if used {
						return db.ErrShopConflict
					}
				}
				jobs = append(jobs, job)
			}
			return sc.Audit(ctx, "collect.queued", "product", in.Groups[0][0].Draft, jobAudit(jobs, in.Publish))
		})
		if errors.Is(err, db.ErrShopConflict) {
			fail(c, 409, "DUPLICATE", "该稿与店铺已有入箱记录，请到任务中心查看，勿重复提交", "refresh")
			return
		}
		if err != nil {
			writeCollectBoxError(c, err)
			return
		}
		c.JSON(http.StatusAccepted, gin.H{"state": "queued", "job_ids": jobs})
	})
}

func jobAudit(ids []uuid.UUID, publish bool) []byte {
	raw, _ := json.Marshal(gin.H{"jobs": ids, "publish": publish})
	return raw
}

type collectJobRun struct {
	work db.CollectWork
	pool *pgxpool.Pool
}

func (j *collectJobRun) transaction(ctx context.Context, active bool, fn func(*identity.Scope) error) error {
	return pgx.BeginFunc(ctx, j.pool, func(tx pgx.Tx) error {
		q := db.New(tx)
		if err := q.BindOrganization(ctx, j.work.Org.String()); err != nil {
			return err
		}
		if active {
			if err := q.CollectActorActive(ctx, j.work.Org, j.work.Member); err != nil {
				return identity.ErrDenied
			}
		}
		return fn(identity.NewBackgroundScope(q, j.work.Org, j.work.Member))
	})
}

func (j *collectJobRun) progress(ctx context.Context, phase string, done, total int, saved *pictureCheckpoint, detail int64) error {
	if j == nil {
		return nil
	}
	patch := gin.H{"phase": phase, "image_done": done, "image_total": total, "shop_ids": collectShopKeys(j.work.Targets)}
	if detail > 0 {
		patch["detail_id"] = fmt.Sprint(detail)
	}
	if saved != nil {
		patch["reuse"] = saved
		patch["reused"] = saved.Reused
	}
	raw, err := json.Marshal(patch)
	if err != nil {
		return err
	}
	return j.transaction(ctx, false, func(sc *identity.Scope) error { return sc.Queries().CollectProgress(ctx, j.work, raw) })
}

func (j *collectJobRun) execute(parent context.Context, svc *assets.Service, cache tkCache) {
	ctx, stop := context.WithTimeout(parent, 12*time.Minute)
	defer stop()
	auth := func(fn func(*identity.Scope) error) error { return j.transaction(ctx, true, fn) }
	persist := func(fn func(context.Context, *identity.Scope) error) error {
		saveCtx, end := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
		defer end()
		return j.transaction(saveCtx, false, func(sc *identity.Scope) error { return fn(saveCtx, sc) })
	}
	// runCollect 仅在外呼创建前返回错误。收到过创建结果的记录一律由回执阶段单独提交。
	_, err := runCollect(ctx, j.work.Targets, j.work.Publish, svc, cache, j, auth, persist)
	if err != nil {
		message := "提交前检查失败 · " + collectDiagnostic(err)
		raw, _ := json.Marshal(gin.H{"message": message, "phase": "checking", "reuse": j.work.Saved, "shop_ids": collectShopKeys(j.work.Targets)})
		if saveErr := persist(func(saveCtx context.Context, sc *identity.Scope) error {
			for _, t := range j.work.Targets {
				if e := sc.Queries().FailCollectBoxItem(saveCtx, j.work.Org, t.Reservation, "failed", message, raw); e != nil {
					return e
				}
			}
			return nil
		}); saveErr != nil {
			slog.Error("入箱检查结果未能保存", "job", j.work.Job)
		}
	}
}

// 只有 API 进程持有妙手凭据。独立轮询已提交的事务，不依赖工作台连接或登录令牌。
func RunCollectQueue(ctx context.Context, pool *pgxpool.Pool, svc *assets.Service, client *redis.Client) {
	go watchCollectPublish(ctx, pool)
	cache := redisTKCache{client: client}
	for ctx.Err() == nil {
		orgs, err := db.New(pool).RuntimeOrganizations(ctx)
		if err != nil && ctx.Err() == nil {
			slog.Warn("入箱队列读取组织失败")
		}
		for _, o := range orgs {
			org := uuid.UUID(o.Bytes)
			j := &collectJobRun{pool: pool}
			err = pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
				q := db.New(tx)
				if e := q.BindOrganization(ctx, org.String()); e != nil {
					return e
				}
				if e := q.RecoverCollect(ctx, org); e != nil {
					return e
				}
				work, e := q.ClaimCollect(ctx, org)
				if errors.Is(e, pgx.ErrNoRows) {
					return nil
				}
				j.work = work
				return e
			})
			if err != nil {
				slog.Warn("入箱队列检查失败", "org", org)
				continue
			}
			if j.work.Job != uuid.Nil {
				func() {
					defer func() {
						if recover() != nil {
							slog.Error("入箱执行中断，将保留待核实保护", "job", j.work.Job)
						}
					}()
					j.execute(ctx, svc, cache)
				}()
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(2 * time.Second):
		}
	}
}

func collectDiagnostic(err error) string {
	var issue *listingProblem
	switch {
	case err == nil:
		return "未取得有效回执"
	case errors.As(err, &issue):
		return issue.Code + " · " + issue.Path + " · " + issue.Message
	case errors.Is(err, identity.ErrDenied):
		return "操作权限或店铺授权已变化"
	case errors.Is(err, identity.ErrInput):
		return "稿件、资产或投店参数已变化，请重新预检"
	case errors.Is(err, ErrMiaoshouNotConfigured):
		return "妙手凭据未配置"
	case errors.Is(err, context.DeadlineExceeded):
		return "执行超时"
	case errors.Is(err, context.Canceled):
		return "执行中断"

	}
	// 不回传数据库原始异常、签名、请求内容和网络地址。
	return m.CollectDiagnostic(err)
}

func collectOutcome(id int64, verified bool, err error) (string, string) {
	if id > 0 {
		if verified {
			return "created", "采集箱已创建并核验，未上架"
		}
		return "created", "已创建，回读或逐店保存未通过，请核实，勿重复创建"
	}
	if errors.Is(err, m.ErrRequestRejected) {
		return "failed", "妙手明确拒绝创建，修正后可重新预检"
	}
	return "uncertain", "创建结果待核实，禁止重复提交"
}

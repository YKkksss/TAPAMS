-- name: BatchSnapshots :many
SELECT b.id,b.kind,b.state,COALESCE(b.selection->>'mode','') AS mode,b.created_at,b.finished_at,b.row_version,
 (SELECT jsonb_object_agg(c.state,c.n) FROM
    (SELECT s.state,count(*) n FROM app.steps s WHERE s.org_id=b.org_id AND s.batch_id=b.id GROUP BY s.state) c)::jsonb AS steps,
 (SELECT jsonb_object_agg(d.state,d.n) FROM
    (SELECT p.state,count(*) n FROM app.publications p WHERE p.org_id=b.org_id AND p.batch_id=b.id GROUP BY p.state) d)::jsonb AS publications
FROM app.batches b WHERE b.org_id=sqlc.arg(org_id)
 AND (sqlc.narg(target)::uuid IS NULL OR b.id=sqlc.narg(target))
 AND (sqlc.arg(kind)::text='' OR b.kind=sqlc.arg(kind))
 AND (sqlc.arg(state)::text='' OR b.state=sqlc.arg(state))
 AND (sqlc.narg(before_at)::timestamptz IS NULL OR (b.created_at,b.id)<(sqlc.narg(before_at),sqlc.narg(before_id)::uuid))
ORDER BY b.created_at DESC,b.id DESC LIMIT sqlc.arg(page_size);

-- name: StepSnapshots :many
SELECT s.id,s.batch_id,s.kind,s.executor,s.state,s.generation,s.progress,s.last_error,s.row_version,s.created_at,
 (s.kind NOT IN ('publish','reconcile') AND s.executor<>'human'
  AND s.required_capability IS DISTINCT FROM 'browser_submit'
  AND s.state IN ('failed','waiting_device','blocked')
  AND NOT EXISTS (SELECT FROM app.step_dependencies d JOIN app.steps r ON r.org_id=d.org_id AND r.id=d.requires_step_id
                  WHERE d.org_id=s.org_id AND d.step_id=s.id AND r.state<>'succeeded')
  AND NOT EXISTS (SELECT FROM app.step_attempts a LEFT JOIN app.external_calls e ON e.org_id=a.org_id AND e.step_attempt_id=a.id
                  WHERE a.org_id=s.org_id AND a.step_id=s.id AND (a.state='running' OR e.state<>'failed'))
  AND NOT EXISTS (SELECT FROM app.submission_permits p WHERE p.org_id=s.org_id AND p.step_id=s.id)
 )::boolean AS safe
FROM app.steps s WHERE s.org_id=sqlc.arg(org_id) AND s.batch_id=sqlc.arg(batch_id)
 AND (sqlc.narg(target)::uuid IS NULL OR s.id=sqlc.narg(target))
 AND (sqlc.arg(executor)::text='' OR s.executor=sqlc.arg(executor))
 AND (sqlc.arg(state)::text='' OR s.state=sqlc.arg(state))
 AND (sqlc.narg(before_at)::timestamptz IS NULL OR (s.created_at,s.id)<(sqlc.narg(before_at),sqlc.narg(before_id)::uuid))
ORDER BY s.created_at DESC,s.id DESC LIMIT sqlc.arg(page_size);

-- name: ReserveCommand :execrows
INSERT INTO app.task_commands(org_id,request_key,request_hash) VALUES($1,$2,$3)
ON CONFLICT DO NOTHING;

-- name: PreviousCommand :one
SELECT request_hash,receipt FROM app.task_commands WHERE org_id=$1 AND request_key=$2;

-- name: CompleteCommand :exec
UPDATE app.task_commands SET receipt=$3 WHERE org_id=$1 AND request_key=$2;

-- name: GetBatchVersion :one
SELECT row_version FROM app.batches WHERE org_id=$1 AND id=$2;

-- name: LockBatch :one
SELECT row_version,state FROM app.batches WHERE org_id=$1 AND id=$2 FOR UPDATE;

-- name: LockStep :one
SELECT batch_id FROM app.steps WHERE org_id=$1 AND id=$2 FOR UPDATE;

-- name: RequeueStep :execrows
UPDATE app.steps SET state='queued',progress=0,last_error=NULL,result=NULL,run_after=clock_timestamp(),
 updated_at=clock_timestamp(),row_version=row_version+1
WHERE org_id=$1 AND id=$2 AND row_version=$3;

-- name: CancelUnstarted :many
UPDATE app.steps s SET state='cancelled',updated_at=clock_timestamp(),row_version=s.row_version+1
WHERE s.org_id=$1 AND s.batch_id=$2 AND s.state IN ('blocked','queued','waiting_device','waiting_human')
 AND NOT EXISTS (SELECT FROM app.submission_permits p WHERE p.org_id=s.org_id AND p.step_id=s.id)
 AND NOT EXISTS (SELECT FROM app.step_attempts a JOIN app.external_calls e ON e.org_id=a.org_id AND e.step_attempt_id=a.id
                 WHERE a.org_id=s.org_id AND a.step_id=s.id AND e.state<>'failed')
 AND NOT EXISTS (SELECT FROM app.publications p WHERE p.org_id=s.org_id AND p.step_id=s.id AND p.state<>'queued')
RETURNING s.id;

-- name: CancelPublications :exec
UPDATE app.publications SET state='cancelled',updated_at=clock_timestamp(),row_version=row_version+1
WHERE org_id=$1 AND step_id=ANY($2::uuid[]) AND state='queued';

-- name: RefreshBatch :one
WITH summary AS (
 SELECT CASE
 WHEN bool_or(s.state NOT IN ('succeeded','failed','cancelled')) THEN 'running'
 WHEN bool_or(s.state='failed') AND bool_or(s.state='succeeded') THEN 'partial_failed'
 WHEN bool_or(s.state='failed') THEN 'failed'
 WHEN bool_or(s.state='cancelled') THEN 'cancelled'
 ELSE 'succeeded' END AS next_state
 FROM app.steps s WHERE s.org_id=$1 AND s.batch_id=$2
)
UPDATE app.batches b SET state=summary.next_state,
 finished_at=CASE WHEN summary.next_state='running' THEN NULL ELSE clock_timestamp() END,
 updated_at=clock_timestamp(),row_version=b.row_version+1
FROM summary WHERE b.org_id=$1 AND b.id=$2 RETURNING b.state;

-- name: ReleaseDependencies :exec
UPDATE app.steps s SET state='queued',updated_at=clock_timestamp(),row_version=s.row_version+1
WHERE s.org_id=$1 AND s.batch_id=$2 AND s.state='blocked' AND s.executor<>'human'
 AND EXISTS (SELECT FROM app.step_dependencies d WHERE d.org_id=s.org_id AND d.step_id=s.id AND d.requires_step_id=$3)
 AND NOT EXISTS (SELECT FROM app.step_dependencies d JOIN app.steps r ON r.org_id=d.org_id AND r.id=d.requires_step_id
                 WHERE d.org_id=s.org_id AND d.step_id=s.id AND r.state<>'succeeded');

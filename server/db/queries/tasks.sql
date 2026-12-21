-- name: ReserveTaskClaim :one
INSERT INTO app.task_claim_requests (id, org_id, request_key, request_hash, device_id)
VALUES ($1,$2,$3,$4,$5)
ON CONFLICT (org_id, request_key) DO NOTHING
RETURNING request_key;

-- name: GetTaskClaim :one
SELECT request_hash, device_id, attempt_id
FROM app.task_claim_requests
WHERE org_id=$1 AND request_key=$2
FOR UPDATE;

-- name: BindTaskClaimAttempt :exec
UPDATE app.task_claim_requests
SET attempt_id=$3
WHERE org_id=$1 AND request_key=$2 AND attempt_id IS NULL;

-- name: DeleteTaskClaim :exec
DELETE FROM app.task_claim_requests
WHERE org_id=$1 AND request_key=$2 AND attempt_id IS NULL;

-- name: FindClaimableStep :one
SELECT s.id, s.batch_id, s.required_capability, s.input, s.generation, s.row_version
FROM app.steps s
WHERE s.org_id=$1
  AND s.executor='local'
  AND s.state='queued'
  AND s.run_after<=clock_timestamp()
  AND s.required_capability=ANY(sqlc.arg(capabilities)::text[])
  AND EXISTS (SELECT FROM app.eligible_devices ed WHERE ed.org_id=s.org_id AND ed.step_id=s.id AND ed.device_id=sqlc.arg(bound_device_id))
  AND (s.bound_device_id IS NULL OR s.bound_device_id=sqlc.arg(bound_device_id))
  AND NOT EXISTS (
      SELECT 1
      FROM app.step_dependencies d
      JOIN app.steps required_step
        ON required_step.org_id=d.org_id AND required_step.id=d.requires_step_id
      WHERE d.org_id=s.org_id AND d.step_id=s.id AND required_step.state<>'succeeded'
  )
ORDER BY s.priority DESC, s.run_after ASC, s.id ASC
FOR UPDATE SKIP LOCKED
LIMIT 1;

-- name: NextTaskAttemptNo :one
SELECT coalesce(max(attempt_no), 0)::bigint + 1 AS attempt_no
FROM app.step_attempts
WHERE org_id=$1 AND step_id=$2;

-- name: MarkStepClaimed :one
UPDATE app.steps
SET state='running', bound_device_id=$3, generation=generation+1, progress=0,
    updated_at=clock_timestamp(), row_version=row_version+1
WHERE org_id=$1 AND id=$2 AND state='queued' AND row_version=$4
RETURNING id, batch_id, required_capability, input, generation;

-- name: InsertTaskAttempt :one
INSERT INTO app.step_attempts (
    id, org_id, step_id, attempt_no, device_id, lease_digest, lease_until,
    heartbeat_at, state, started_at
)
VALUES ($1,$2,$3,$4,$5,$6,$7,clock_timestamp(),'running',clock_timestamp())
RETURNING id, step_id, lease_until, state;

-- name: GetTaskAssignment :one
SELECT s.id AS step_id, s.batch_id, a.id AS attempt_id, s.generation,
       a.lease_until, s.required_capability, s.input
FROM app.steps s
JOIN app.step_attempts a ON a.org_id=s.org_id AND a.step_id=s.id
WHERE s.org_id=$1 AND s.id=$2 AND a.id=$3;

-- name: GetTaskAttempt :one
SELECT a.id, a.step_id, a.device_id, a.lease_digest, a.lease_until,
       a.state, a.result_hash, s.generation, s.state AS step_state
FROM app.step_attempts a
JOIN app.steps s ON s.org_id=a.org_id AND s.id=a.step_id
WHERE a.org_id=$1 AND a.id=$2 AND a.step_id=$3;

-- name: GetTaskAttemptByID :one
SELECT a.id, a.step_id, a.device_id, a.lease_digest, a.lease_until,
       a.state, a.result_hash, s.generation, s.state AS step_state
FROM app.step_attempts a
JOIN app.steps s ON s.org_id=a.org_id AND s.id=a.step_id
WHERE a.org_id=$1 AND a.id=$2 FOR UPDATE OF a,s;

-- name: RenewTaskLease :one
UPDATE app.step_attempts a
SET lease_until=$6, heartbeat_at=clock_timestamp(), updated_at=clock_timestamp(), row_version=a.row_version+1
FROM app.steps s
WHERE a.org_id=$1 AND a.id=$2 AND a.step_id=$3 AND a.device_id=$4
  AND a.state='running' AND a.lease_digest=$5 AND a.lease_until>clock_timestamp()
  AND s.org_id=a.org_id AND s.id=a.step_id AND s.state='running'
RETURNING a.step_id, a.lease_until;

-- name: RotateTaskLease :one
UPDATE app.step_attempts a
SET lease_digest=$4, lease_until=$5, heartbeat_at=clock_timestamp(),
    updated_at=clock_timestamp(), row_version=row_version+1
WHERE a.org_id=$1 AND a.id=$2 AND a.device_id=$3 AND a.state='running' AND lease_until>clock_timestamp()
 AND NOT EXISTS (SELECT FROM app.submission_permits p WHERE p.org_id=$1 AND p.step_attempt_id=$2)
RETURNING step_id, lease_until;

-- name: UpdateTaskProgress :exec
UPDATE app.steps
SET progress=$3, updated_at=clock_timestamp(), row_version=row_version+1
WHERE org_id=$1 AND id=$2 AND state='running' AND generation=$4;

-- name: ExpireTaskAttempt :exec
UPDATE app.step_attempts
SET state='expired', ended_at=clock_timestamp(), lease_until=NULL,
    updated_at=clock_timestamp(), row_version=row_version+1
WHERE org_id=$1 AND id=$2 AND state='running' AND lease_until<=clock_timestamp();

-- name: FinishTaskAttempt :one
UPDATE app.step_attempts a
SET state=$5, ended_at=clock_timestamp(), lease_until=NULL, result_hash=$6,
    error_code=$7, updated_at=clock_timestamp(), row_version=a.row_version+1
FROM app.steps s
WHERE a.org_id=$1 AND a.id=$2 AND a.step_id=$3 AND a.device_id=$4
  AND a.state='running' AND a.lease_digest=$8 AND a.lease_until>clock_timestamp()
  AND s.org_id=a.org_id AND s.id=a.step_id AND s.state='running'
RETURNING a.step_id;

-- name: FinishTaskStep :one
UPDATE app.steps
SET state=$3, result=$4, last_error=$5, progress=$6,
    updated_at=clock_timestamp(), row_version=row_version+1
WHERE org_id=$1 AND id=$2 AND state='running' AND generation=$7
RETURNING id, batch_id, kind, executor, state, generation, progress, result, last_error, row_version;

-- name: GetTaskStep :one
SELECT id, batch_id, kind, executor, state, generation, progress, result, last_error, row_version
FROM app.steps
WHERE org_id=$1 AND id=$2;

-- name: LockRuntime :exec
SELECT pg_advisory_xact_lock(hashtextextended(sqlc.arg(organization)::text,301));

-- name: CheckExecutor :one
SELECT EXISTS(SELECT FROM app.eligible_devices WHERE org_id=$1 AND step_id=$2 AND device_id=$3);

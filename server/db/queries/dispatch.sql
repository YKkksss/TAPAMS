-- name: RuntimeOrganizations :many
SELECT id FROM app.organizations ORDER BY id;

-- name: RepairOutbox :exec
UPDATE app.outbox_events SET sent_at=NULL,available_at=clock_timestamp(),row_version=row_version+1,updated_at=clock_timestamp()
WHERE org_id=$1 AND consumed_at IS NULL AND sent_at<clock_timestamp()-interval '5 minutes';

-- name: TakeDelivery :one
UPDATE app.outbox_events SET consumed_at=clock_timestamp(),row_version=row_version+1,updated_at=clock_timestamp()
WHERE org_id=$1 AND id=$2 AND consumed_at IS NULL AND available_at<=clock_timestamp()
RETURNING step_id,kind,payload,event_key;

-- name: DispatchStep :one
SELECT batch_id,executor,kind,state,row_version,required_capability,input,generation FROM app.steps
WHERE org_id=$1 AND id=$2 FOR UPDATE;

-- name: SignalDevice :exec
INSERT INTO app.task_events(org_id,event_type,payload,target_step_id)
VALUES ($1,'device-task.available',jsonb_build_object('capability',sqlc.arg(capability)::text),sqlc.arg(step_id));

-- name: ExpiredLeases :many
SELECT a.id,a.step_id,s.batch_id,
 EXISTS(SELECT FROM app.submission_permits p WHERE p.org_id=a.org_id AND p.step_attempt_id=a.id) AS permitted
FROM app.step_attempts a JOIN app.steps s ON s.org_id=a.org_id AND s.id=a.step_id
WHERE a.org_id=$1 AND a.state='running' AND a.device_id IS NOT NULL AND a.lease_until<=clock_timestamp()
 AND s.state='running' ORDER BY a.lease_until LIMIT 100 FOR UPDATE OF a,s SKIP LOCKED;

-- name: RecoverLocalStep :exec
UPDATE app.steps SET state=$3, last_error=$4,updated_at=clock_timestamp(),row_version=row_version+1
WHERE org_id=$1 AND id=$2 AND state='running';

-- name: CompleteCloudStep :execrows
UPDATE app.steps SET state=$3,progress=$4,last_error=$5,generation=generation+1,
 updated_at=clock_timestamp(),row_version=row_version+1
WHERE org_id=$1 AND id=$2 AND state='queued';

-- name: RecordCloudAttempt :exec
INSERT INTO app.step_attempts(id,org_id,step_id,attempt_no,worker_key,lease_digest,state,started_at,ended_at)
VALUES ($1,$2,$3,$4,$5,$6,$7,clock_timestamp(),clock_timestamp());

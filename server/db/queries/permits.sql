-- name: GetSubmissionPermitByRequest :one
SELECT id, org_id, step_id, step_attempt_id, device_id, publication_id, shop_id,
       request_hash, payload_hash, operation_key, valid_until, consumed_at
FROM app.submission_permits
WHERE org_id=$1 AND request_key=$2
FOR UPDATE;

-- name: InsertSubmissionPermit :one
INSERT INTO app.submission_permits (
    id, org_id, step_id, step_attempt_id, device_id, publication_id, shop_id,
    request_key, request_hash, payload_hash, operation_key, valid_until
)
VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
ON CONFLICT DO NOTHING
RETURNING id, operation_key, valid_until;

-- name: ConsumeSubmissionPermit :one
UPDATE app.submission_permits
SET consumed_at=clock_timestamp(), updated_at=clock_timestamp(), row_version=row_version+1
WHERE org_id=$1 AND id=$2 AND step_attempt_id=$3 AND device_id=$4
  AND consumed_at IS NULL
RETURNING id;

-- name: GetTaskCapability :one
SELECT required_capability
FROM app.steps
WHERE org_id=$1 AND id=$2;

-- name: GetSubmissionPublication :one
SELECT p.state, s.input, sh.integration_id, p.product_id
FROM app.publications AS p
JOIN app.steps s ON s.org_id=p.org_id AND s.id=p.step_id
JOIN app.products pr ON pr.org_id=p.org_id AND pr.id=p.product_id AND pr.state='frozen' AND pr.frozen_at IS NOT NULL
JOIN app.shops sh ON sh.org_id=p.org_id AND sh.id=p.shop_id
JOIN app.device_shops ds ON ds.org_id=sh.org_id AND ds.shop_id=sh.id AND ds.device_id=s.bound_device_id
JOIN app.integrations i ON i.org_id=sh.org_id AND i.id=sh.integration_id
JOIN app.devices d ON d.org_id=s.org_id AND d.id=s.bound_device_id
JOIN app.eligible_devices ed ON ed.org_id=s.org_id AND ed.device_id=d.id AND ed.step_id=s.id
WHERE p.org_id=$1 AND p.id=sqlc.arg(publication_id) AND p.shop_id=sqlc.arg(shop_id) AND p.step_id=sqlc.arg(step_id)
 AND s.kind='publish' AND s.state='running' AND s.bound_device_id=sqlc.arg(device_id)
 AND s.input->>'payload_hash'=sqlc.arg(payload_hash)::text
 AND s.input->>'publication_id'=p.id::text AND s.input->>'shop_id'=p.shop_id::text
 AND s.input->>'product_id'=p.product_id::text
FOR UPDATE OF p,sh,ds,i,d,pr;

-- name: BeginBrowserCall :execrows
WITH started AS (
 UPDATE app.publications SET state='submitting',row_version=row_version+1,updated_at=clock_timestamp()
 WHERE org_id=sqlc.arg(org_id) AND id=sqlc.arg(publication_id) AND state='queued'
 AND NOT EXISTS(SELECT FROM app.publication_attempts pa WHERE pa.org_id=sqlc.arg(org_id)
   AND pa.publication_id=sqlc.arg(publication_id) AND pa.state<>'failed')
 RETURNING id
), registered AS (
 INSERT INTO app.external_calls(id,org_id,step_attempt_id,integration_id,channel,operation,operation_key,request_hash,state,prepared_at)
 SELECT sqlc.arg(call_id),sqlc.arg(org_id),sqlc.arg(attempt_id),sqlc.arg(integration_id),'browser','publish',sqlc.arg(operation_key),sqlc.arg(payload_hash),'prepared',clock_timestamp()
 FROM started RETURNING id
)
INSERT INTO app.publication_attempts(id,org_id,publication_id,attempt_no,call_id,request_snapshot,payload_hash,state,requested_by)
SELECT gen_random_uuid(),sqlc.arg(org_id),sqlc.arg(publication_id),
 (SELECT coalesce(max(pa.attempt_no),0)+1 FROM app.publication_attempts pa WHERE pa.org_id=sqlc.arg(org_id) AND pa.publication_id=sqlc.arg(publication_id)),
 registered.id,sqlc.arg(snapshot)::jsonb,sqlc.arg(payload_hash),'submitting',sqlc.arg(member_id)
FROM registered;

-- name: RecordBrowserOutcome :execrows
WITH calls AS (
 UPDATE app.external_calls ec SET state=sqlc.arg(call_state),provider_task_id=sqlc.narg(provider_id),
 updated_at=clock_timestamp(),row_version=row_version+1
 WHERE ec.org_id=sqlc.arg(org_id) AND ec.step_attempt_id=sqlc.arg(attempt_id) AND state='prepared' AND channel='browser'
 RETURNING id,org_id
), history AS (
 UPDATE app.publication_attempts pa SET state=sqlc.arg(new_state),updated_at=clock_timestamp(),row_version=pa.row_version+1,
 finished_at=CASE WHEN sqlc.arg(new_state)::text='failed' THEN clock_timestamp() END
 FROM calls c WHERE pa.org_id=c.org_id AND pa.call_id=c.id AND pa.state='submitting'
 RETURNING pa.publication_id,pa.org_id
)
UPDATE app.publications p SET state=sqlc.arg(new_state),updated_at=clock_timestamp(),row_version=p.row_version+1
FROM history h WHERE p.id=h.publication_id AND p.org_id=h.org_id AND p.state='submitting';

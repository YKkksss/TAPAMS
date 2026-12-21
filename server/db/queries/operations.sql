-- name: LockDevice :one
SELECT row_version FROM app.devices
WHERE org_id=$1 AND id=$2 AND registered_by=$3 AND state='active'
FOR UPDATE;

-- name: Heartbeat :one
UPDATE app.devices SET capabilities=$1, client_version=$2, last_seen_at=clock_timestamp(),
    updated_at=clock_timestamp(), row_version=row_version+1
WHERE org_id=$3 AND id=$4 AND row_version=$5 AND state='active'
RETURNING id, label, capabilities, client_version, state, last_seen_at, row_version;

-- name: PreviousHeartbeat :one
SELECT changes FROM app.audit_events
WHERE org_id=$1 AND id=$2 AND actor_id=$3 AND device_id=$4 AND action='devicePresence';

-- name: ListDevices :many
SELECT id, label, capabilities, client_version, state, last_seen_at, row_version, created_at
FROM app.devices WHERE org_id=$1
AND (sqlc.narg(before_time)::timestamptz IS NULL OR (created_at,id)<(sqlc.narg(before_time),sqlc.arg(before_id)::uuid))
ORDER BY created_at DESC, id DESC LIMIT sqlc.arg(page_size);

-- name: ListIntegrations :many
SELECT id, provider, state, expires_at, created_at
FROM app.integrations WHERE org_id=$1 AND (sqlc.arg(provider)::text='' OR provider=sqlc.arg(provider))
AND (sqlc.narg(before_time)::timestamptz IS NULL OR (created_at,id)<(sqlc.narg(before_time),sqlc.arg(before_id)::uuid))
ORDER BY created_at DESC, id DESC LIMIT sqlc.arg(page_size);

-- name: ListAudit :many
SELECT e.id, actor_id, request_id, action, entity_type, entity_id, occurred_at,
       COALESCE(u.display_name,'')::text AS actor_name
FROM app.audit_events e
LEFT JOIN app.members m ON m.org_id=e.org_id AND m.id=e.actor_id
LEFT JOIN app.users u ON u.id=m.user_id
WHERE e.org_id=$1
AND (sqlc.narg(entity)::uuid IS NULL OR entity_id=sqlc.narg(entity))
AND (sqlc.arg(request)::text='' OR request_id=sqlc.arg(request))
AND (sqlc.narg(start_time)::timestamptz IS NULL OR occurred_at>=sqlc.narg(start_time))
AND (sqlc.narg(end_time)::timestamptz IS NULL OR occurred_at<sqlc.narg(end_time))
AND (sqlc.narg(before_time)::timestamptz IS NULL OR (occurred_at,e.id)<(sqlc.narg(before_time),sqlc.arg(before_id)::uuid))
ORDER BY occurred_at DESC, e.id DESC LIMIT sqlc.arg(page_size);

-- name: ListUsage :many
SELECT id, metric, quantity::text AS quantity, unit, coalesce(amount::text,'')::text AS amount,
       coalesce(currency,'')::text AS currency, occurred_at
FROM app.usage_events WHERE org_id=$1 AND (sqlc.arg(metric)::text='' OR metric=sqlc.arg(metric))
AND (sqlc.narg(start_time)::timestamptz IS NULL OR occurred_at>=sqlc.narg(start_time))
AND (sqlc.narg(end_time)::timestamptz IS NULL OR occurred_at<sqlc.narg(end_time))
AND (sqlc.narg(before_time)::timestamptz IS NULL OR (occurred_at,id)<(sqlc.narg(before_time),sqlc.arg(before_id)::uuid))
ORDER BY occurred_at DESC, id DESC LIMIT sqlc.arg(page_size);

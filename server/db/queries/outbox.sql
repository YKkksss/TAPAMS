-- name: ClaimOutboxEvents :many
SELECT x.id::uuid AS id,x.org_id::uuid AS org_id,x.step_id::uuid AS step_id,x.event_key::text AS event_key,x.kind::text AS kind,x.payload::jsonb AS payload,x.send_count::int AS send_count
FROM app.claim_outbox_events(sqlc.arg(page_size)::int,sqlc.arg(lock_seconds)::int,sqlc.arg(claim_key)::uuid) AS x;

-- name: MarkOutboxSent :one
SELECT app.mark_outbox_sent(sqlc.arg(id)::uuid,sqlc.arg(claim_key)::uuid)::bool AS changed;

-- name: ReleaseOutboxEvent :one
SELECT app.release_outbox_event(sqlc.arg(id)::uuid,sqlc.arg(claim_key)::uuid,sqlc.arg(error)::text,sqlc.arg(delay_seconds)::int)::bool AS changed;

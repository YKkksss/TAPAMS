-- name: KnownTaskCursor :one
SELECT EXISTS(SELECT FROM app.task_events WHERE org_id=$1 AND sequence_id=$2);

-- name: ListTaskEventsAfter :many
SELECT e.sequence_id,e.event_type,e.payload,e.created_at
FROM app.task_events e
WHERE e.org_id=$1 AND e.sequence_id>$2
 AND (e.event_type<>'device-task.available' OR (sqlc.arg(can_claim)::boolean AND EXISTS(
 SELECT FROM app.eligible_devices d JOIN app.steps s ON s.org_id=d.org_id AND s.id=d.step_id
 WHERE d.org_id=e.org_id AND d.device_id=sqlc.arg(device_id) AND d.step_id=e.target_step_id AND s.state='queued')))
ORDER BY e.sequence_id ASC LIMIT sqlc.arg(page_size);

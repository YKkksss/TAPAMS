-- +goose Up
-- P03 可靠投递：通过受控 SECURITY DEFINER 函数让 Worker 跨组织处理待投递事件。
-- Worker 不获得 app.outbox_events 的通用 UPDATE 权限；函数仅接受随机 claim_key 并校验归属。
ALTER TABLE app.outbox_events NO FORCE ROW LEVEL SECURITY;

-- +goose StatementBegin
CREATE FUNCTION app.claim_outbox_events(p_limit integer, p_lock_seconds integer, p_claim_key uuid)
RETURNS TABLE (
    id uuid,
    org_id uuid,
    step_id uuid,
    event_key text,
    kind text,
    payload jsonb,
    send_count integer
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = app, pg_catalog
AS $$
    WITH candidates AS (
        SELECT o.id
        FROM app.outbox_events AS o
        WHERE o.sent_at IS NULL
          AND o.available_at <= clock_timestamp()
          AND (o.locked_until IS NULL OR o.locked_until <= clock_timestamp())
        ORDER BY o.available_at, o.id
        FOR UPDATE SKIP LOCKED
        LIMIT greatest(1, least(coalesce(p_limit, 50), 500))
    )
    UPDATE app.outbox_events AS o
    SET locked_until = clock_timestamp() + make_interval(secs => greatest(1, least(coalesce(p_lock_seconds, 60), 900))),
        claim_key = p_claim_key,
        send_count = o.send_count + 1,
        updated_at = clock_timestamp(),
        row_version = o.row_version + 1
    FROM candidates AS c
    WHERE o.id = c.id
    RETURNING o.id, o.org_id, o.step_id, o.event_key, o.kind, o.payload, o.send_count;
$$;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE FUNCTION app.mark_outbox_sent(p_id uuid, p_claim_key uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app, pg_catalog
AS $$
DECLARE
    changed integer;
BEGIN
    UPDATE app.outbox_events
    SET sent_at = clock_timestamp(), locked_until = NULL, claim_key = NULL,
        last_error = NULL, updated_at = clock_timestamp(), row_version = row_version + 1
    WHERE id = p_id AND sent_at IS NULL AND claim_key = p_claim_key;
    GET DIAGNOSTICS changed = ROW_COUNT;
    RETURN changed = 1;
END;
$$;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE FUNCTION app.release_outbox_event(p_id uuid, p_claim_key uuid, p_error text, p_delay_seconds integer)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app, pg_catalog
AS $$
DECLARE
    changed integer;
BEGIN
    UPDATE app.outbox_events
    SET locked_until = NULL, claim_key = NULL,
        available_at = clock_timestamp() + make_interval(secs => greatest(1, least(coalesce(p_delay_seconds, 5), 3600))),
        last_error = left(coalesce(p_error, '投递失败'), 2000),
        updated_at = clock_timestamp(), row_version = row_version + 1
    WHERE id = p_id AND sent_at IS NULL AND claim_key = p_claim_key;
    GET DIAGNOSTICS changed = ROW_COUNT;
    RETURN changed = 1;
END;
$$;
-- +goose StatementEnd

REVOKE ALL ON FUNCTION app.claim_outbox_events(integer, integer, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.mark_outbox_sent(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.release_outbox_event(uuid, uuid, text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.claim_outbox_events(integer, integer, uuid) TO tapams_worker;
GRANT EXECUTE ON FUNCTION app.mark_outbox_sent(uuid, uuid) TO tapams_worker;
GRANT EXECUTE ON FUNCTION app.release_outbox_event(uuid, uuid, text, integer) TO tapams_worker;

COMMENT ON FUNCTION app.claim_outbox_events(integer, integer, uuid) IS 'Worker 原子领取待投递事件';
COMMENT ON FUNCTION app.mark_outbox_sent(uuid, uuid) IS '确认事件已进入 Redis 队列';
COMMENT ON FUNCTION app.release_outbox_event(uuid, uuid, text, integer) IS '释放事件并安排退避重试';

-- +goose Down
DROP FUNCTION app.release_outbox_event(uuid, uuid, text, integer);
DROP FUNCTION app.mark_outbox_sent(uuid, uuid);
DROP FUNCTION app.claim_outbox_events(integer, integer, uuid);
ALTER TABLE app.outbox_events FORCE ROW LEVEL SECURITY;

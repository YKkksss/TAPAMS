-- +goose Up
-- P03 SSE 事件日志：只传递资源变更通知，不携带租约、Cookie 或浏览器指令。
CREATE TABLE app.task_events (
    sequence_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES app.organizations (id) ON DELETE RESTRICT,
    event_type text NOT NULL CHECK (btrim(event_type) <> ''),
    payload jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_task_events_org_sequence ON app.task_events (org_id, sequence_id);
COMMENT ON TABLE app.task_events IS '任务状态 SSE 事件日志';

ALTER TABLE app.task_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.task_events FORCE ROW LEVEL SECURITY;
CREATE POLICY task_events_org_isolation ON app.task_events
    USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
    WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

GRANT SELECT ON app.task_events TO tapams_api, tapams_worker;
GRANT INSERT ON app.task_events TO tapams_api, tapams_worker;
GRANT USAGE, SELECT ON SEQUENCE app.task_events_sequence_id_seq TO tapams_api, tapams_worker;

-- +goose Down
LOCK TABLE app.task_events IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
    IF EXISTS (SELECT FROM app.task_events) THEN
        RAISE EXCEPTION '任务事件已有数据，拒绝删表回滚';
    END IF;
END $$;
DROP TABLE app.task_events RESTRICT;

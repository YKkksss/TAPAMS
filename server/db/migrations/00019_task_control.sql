-- +goose Up
-- 旧数据如有重复许可，必须人工核对，不能自动选择其中一条。
CREATE UNIQUE INDEX ux_permit_attempt ON app.submission_permits(org_id,step_attempt_id);
CREATE INDEX ix_permit_publication ON app.submission_permits(org_id,publication_id);
GRANT SELECT ON app.submission_permits TO tapams_worker;
GRANT SELECT (id) ON app.organizations TO tapams_worker;
ALTER TABLE app.outbox_events ADD COLUMN consumed_at timestamptz;
GRANT UPDATE (consumed_at) ON app.outbox_events TO tapams_worker;
CREATE INDEX ix_unconsumed ON app.outbox_events(org_id,sent_at) WHERE consumed_at IS NULL;
CREATE INDEX ix_batch_page ON app.batches(org_id,created_at DESC,id DESC);
CREATE INDEX ix_step_page ON app.steps(org_id,batch_id,created_at DESC,id DESC);

ALTER TABLE app.task_events ADD COLUMN target_step_id uuid;
GRANT UPDATE(progress) ON app.steps TO tapams_worker;
CREATE TABLE app.task_commands (
    org_id uuid NOT NULL REFERENCES app.organizations(id),
    request_key uuid NOT NULL,
    request_hash bytea NOT NULL CHECK (octet_length(request_hash)=32),
    receipt jsonb,
    PRIMARY KEY(org_id,request_key)
);
ALTER TABLE app.task_commands ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.task_commands FORCE ROW LEVEL SECURITY;
CREATE POLICY org_scope ON app.task_commands USING (org_id=NULLIF(current_setting('app.org_id',true),'')::uuid);
GRANT SELECT,INSERT,UPDATE(receipt) ON app.task_commands TO tapams_api;

-- 让同一组织先取得事务锁再分配事件序号，避免晚提交的小序号被重连游标跳过。
-- +goose StatementBegin
CREATE FUNCTION app.notify_task_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    data jsonb;
    topic text;
BEGIN
    PERFORM pg_advisory_xact_lock(hashtextextended(NEW.org_id::text, 301));
    IF TG_TABLE_NAME='batches' THEN
        topic := 'batch.changed';
        data := jsonb_build_object('batch_id',NEW.id);
    ELSIF TG_TABLE_NAME='publications' THEN
        topic := 'publication.changed';
        data := jsonb_build_object('batch_id',NEW.batch_id,'publication_id',NEW.id);
    ELSE
        topic := 'step.changed';
        data := jsonb_build_object('batch_id',NEW.batch_id,'step_id',NEW.id,'state',NEW.state);
        IF NEW.state='queued' AND NEW.executor<>'human' AND (TG_OP='INSERT' OR OLD.state<>'queued') THEN
            INSERT INTO app.outbox_events(id,org_id,step_id,event_key,kind,payload,available_at)
            VALUES(gen_random_uuid(),NEW.org_id,NEW.id,'ready:'||NEW.id||':'||NEW.row_version,
                   NEW.kind,jsonb_build_object('row_version',NEW.row_version),NEW.run_after);
        END IF;
    END IF;
    INSERT INTO app.task_events(org_id,event_type,payload)
    VALUES(NEW.org_id,topic,data||jsonb_build_object('row_version',NEW.row_version));
    RETURN NEW;
END $$;
-- +goose StatementEnd
CREATE TRIGGER batch_events AFTER INSERT OR UPDATE ON app.batches FOR EACH ROW EXECUTE FUNCTION app.notify_task_change();
CREATE TRIGGER step_events AFTER INSERT OR UPDATE ON app.steps FOR EACH ROW EXECUTE FUNCTION app.notify_task_change();
CREATE TRIGGER publication_events AFTER INSERT OR UPDATE ON app.publications FOR EACH ROW EXECUTE FUNCTION app.notify_task_change();

CREATE VIEW app.eligible_devices WITH (security_invoker=true) AS
SELECT s.org_id,s.id AS step_id,d.id AS device_id
FROM app.steps s JOIN app.devices d ON d.org_id=s.org_id
 AND (s.bound_device_id IS NULL OR s.bound_device_id=d.id)
 AND d.state='active' AND s.required_capability=ANY(d.capabilities)
WHERE s.executor='local' AND (s.shop_id IS NULL OR EXISTS (
 SELECT FROM app.device_shops ds JOIN app.shops sh ON sh.org_id=ds.org_id AND sh.id=ds.shop_id
 JOIN app.integrations i ON i.org_id=sh.org_id AND i.id=sh.integration_id
 WHERE ds.org_id=s.org_id AND ds.shop_id=s.shop_id AND ds.device_id=d.id
 AND ds.enabled AND ds.verified_at IS NOT NULL AND ds.binding_key=s.input->>'binding_key'
 AND sh.removed_at IS NULL AND sh.auth_state='active' AND i.state='active'
 AND (sh.auth_expires_at IS NULL OR sh.auth_expires_at>clock_timestamp())
 AND (i.expires_at IS NULL OR i.expires_at>clock_timestamp())
));
GRANT SELECT ON app.eligible_devices TO tapams_api;

-- +goose Down
DROP VIEW app.eligible_devices;
-- +goose StatementBegin
DO $$
BEGIN
    IF EXISTS (SELECT FROM app.task_commands) OR EXISTS (SELECT FROM app.outbox_events WHERE consumed_at IS NOT NULL) THEN
        RAISE EXCEPTION '已有任务回执，拒绝回滚';
    END IF;
END $$;
-- +goose StatementEnd
DROP TRIGGER publication_events ON app.publications;
DROP TRIGGER step_events ON app.steps;
DROP TRIGGER batch_events ON app.batches;
DROP FUNCTION app.notify_task_change();
DROP TABLE app.task_commands;
ALTER TABLE app.task_events DROP COLUMN target_step_id;
REVOKE UPDATE(progress) ON app.steps FROM tapams_worker;
DROP INDEX app.ix_step_page, app.ix_batch_page, app.ix_unconsumed;
ALTER TABLE app.outbox_events DROP COLUMN consumed_at;
REVOKE SELECT (id) ON app.organizations FROM tapams_worker;
REVOKE SELECT ON app.submission_permits FROM tapams_worker;
DROP INDEX app.ix_permit_publication,app.ux_permit_attempt;

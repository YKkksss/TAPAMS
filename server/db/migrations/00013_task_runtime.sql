-- +goose Up
-- P03 设备任务租约与领取幂等记录。

ALTER TABLE app.steps
    ADD COLUMN progress int NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100);

CREATE TABLE app.task_claim_requests (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES app.organizations (id) ON DELETE RESTRICT,
    request_key text NOT NULL CHECK (btrim(request_key) <> ''),
    request_hash bytea NOT NULL CHECK (octet_length(request_hash) = 32),
    device_id uuid NOT NULL,
    attempt_id uuid,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (org_id, id),
    UNIQUE (org_id, request_key),
    FOREIGN KEY (org_id, device_id) REFERENCES app.devices (org_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (org_id, attempt_id) REFERENCES app.step_attempts (org_id, id) ON DELETE RESTRICT
);
COMMENT ON TABLE app.task_claim_requests IS '本地任务领取幂等记录';

ALTER TABLE app.task_claim_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.task_claim_requests FORCE ROW LEVEL SECURITY;
CREATE POLICY task_claim_requests_org_isolation ON app.task_claim_requests
    USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
    WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE ON app.task_claim_requests TO tapams_api;
GRANT UPDATE (progress) ON app.steps TO tapams_api;

-- +goose Down
LOCK TABLE app.task_claim_requests, app.steps IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
    IF EXISTS (SELECT FROM app.task_claim_requests) THEN
        RAISE EXCEPTION '任务领取幂等记录已有数据，拒绝删表回滚';
    END IF;
END $$;
DROP TABLE app.task_claim_requests RESTRICT;
ALTER TABLE app.steps DROP COLUMN progress;

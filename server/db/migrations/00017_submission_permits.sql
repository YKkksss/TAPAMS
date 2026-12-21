-- +goose Up
-- P03 浏览器提交许可：一次性、短时、绑定当前任务尝试。
CREATE TABLE app.submission_permits (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES app.organizations (id) ON DELETE RESTRICT,
    step_id uuid NOT NULL,
    step_attempt_id uuid NOT NULL,
    device_id uuid NOT NULL,
    publication_id uuid NOT NULL,
    shop_id uuid NOT NULL,
    request_key text NOT NULL CHECK (btrim(request_key) <> ''),
    request_hash bytea NOT NULL CHECK (octet_length(request_hash) = 32),
    payload_hash bytea NOT NULL CHECK (octet_length(payload_hash) = 32),
    operation_key text NOT NULL CHECK (btrim(operation_key) <> ''),
    valid_until timestamptz NOT NULL,
    consumed_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    row_version bigint NOT NULL DEFAULT 1 CHECK (row_version > 0),
    UNIQUE (org_id, id),
    UNIQUE (org_id, request_key),
    UNIQUE (org_id, operation_key),
    FOREIGN KEY (org_id, step_id) REFERENCES app.steps (org_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (org_id, step_attempt_id) REFERENCES app.step_attempts (org_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (org_id, device_id) REFERENCES app.devices (org_id, id) ON DELETE RESTRICT,
    CHECK (consumed_at IS NULL OR consumed_at >= created_at)
);
COMMENT ON TABLE app.submission_permits IS '浏览器外部提交的一次性短时许可';

ALTER TABLE app.submission_permits ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.submission_permits FORCE ROW LEVEL SECURITY;
CREATE POLICY submission_permits_org_isolation ON app.submission_permits
    USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
    WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

GRANT SELECT, INSERT ON app.submission_permits TO tapams_api;
GRANT UPDATE (consumed_at, updated_at, row_version) ON app.submission_permits TO tapams_api;

-- +goose Down
LOCK TABLE app.submission_permits IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
    IF EXISTS (SELECT FROM app.submission_permits) THEN
        RAISE EXCEPTION '提交许可已有数据，拒绝删表回滚';
    END IF;
END $$;
DROP TABLE app.submission_permits RESTRICT;

-- +goose Up
-- 文件上传和完成操作的持久化幂等记录。

CREATE TABLE app.asset_requests (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES app.organizations (id) ON DELETE RESTRICT,
    operation text NOT NULL CHECK (btrim(operation) <> ''),
    request_key text NOT NULL CHECK (btrim(request_key) <> ''),
    request_hash bytea NOT NULL CHECK (octet_length(request_hash) = 32),
    asset_id uuid NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (org_id, id),
    UNIQUE (org_id, operation, request_key),
    FOREIGN KEY (org_id, asset_id) REFERENCES app.assets (org_id, id) ON DELETE RESTRICT
);
COMMENT ON TABLE app.asset_requests IS '文件操作幂等记录';

ALTER TABLE app.asset_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.asset_requests FORCE ROW LEVEL SECURITY;
CREATE POLICY asset_requests_org_isolation ON app.asset_requests
    USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
    WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

GRANT SELECT, INSERT ON app.asset_requests TO tapams_api;

-- +goose Down
LOCK TABLE app.asset_requests IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
    IF EXISTS (SELECT FROM app.asset_requests) THEN
        RAISE EXCEPTION '文件幂等记录已有数据，拒绝删表回滚';
    END IF;
END $$;
DROP TABLE app.asset_requests RESTRICT;

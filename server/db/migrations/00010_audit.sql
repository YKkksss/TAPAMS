-- +goose Up
-- 审计与历史导入。

CREATE TABLE app.audit_events (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES app.organizations (id) ON DELETE RESTRICT,
    actor_id uuid,
    device_id uuid,
    request_id text NOT NULL CHECK (btrim(request_id) <> ''),
    action text NOT NULL CHECK (btrim(action) <> ''),
    entity_type text NOT NULL CHECK (btrim(entity_type) <> ''),
    entity_id uuid NOT NULL,
    changes jsonb NOT NULL,
    occurred_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (org_id, id),
    FOREIGN KEY (org_id, actor_id) REFERENCES app.members (org_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (org_id, device_id) REFERENCES app.devices (org_id, id) ON DELETE RESTRICT
);
COMMENT ON TABLE app.audit_events IS '审计事件';

CREATE TABLE app.legacy_mappings (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES app.organizations (id) ON DELETE RESTRICT,
    source_system text NOT NULL CHECK (btrim(source_system) <> ''),
    entity_type text NOT NULL CHECK (btrim(entity_type) <> ''),
    legacy_key text NOT NULL CHECK (btrim(legacy_key) <> ''),
    target_id uuid NOT NULL,
    source_hash bytea NOT NULL,
    import_run uuid NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (org_id, id),
    UNIQUE (org_id, source_system, entity_type, legacy_key)
);
COMMENT ON TABLE app.legacy_mappings IS '旧数据映射';

-- +goose Down
-- 只允许回退空表，已有业务数据时必须通过前向迁移修复。
LOCK TABLE app.audit_events, app.legacy_mappings IN ACCESS EXCLUSIVE MODE;
-- +goose StatementBegin
DO $$
BEGIN
    IF EXISTS (SELECT FROM app.audit_events)
       OR EXISTS (SELECT FROM app.legacy_mappings) THEN
        RAISE EXCEPTION '该组业务表已有数据，拒绝删表回滚';
    END IF;
END $$;
-- +goose StatementEnd
DROP TABLE app.legacy_mappings RESTRICT;
DROP TABLE app.audit_events RESTRICT;

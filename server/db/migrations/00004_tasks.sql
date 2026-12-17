-- +goose Up
-- 调度和可靠投递。

CREATE TABLE app.batches (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES app.organizations (id) ON DELETE RESTRICT,
    kind text NOT NULL CHECK (kind IN ('trend', 'link', 'upload', 'extract', 'generate', 'inspect', 'archive', 'compose', 'publish', 'reconcile', 'shop_sync', 'production')),
    request_key text NOT NULL CHECK (btrim(request_key) <> ''),
    request_hash bytea NOT NULL,
    created_by uuid,
    selection jsonb NOT NULL,
    state text NOT NULL CHECK (state IN ('created', 'running', 'succeeded', 'partial_failed', 'failed', 'cancelled')),
    finished_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    row_version bigint NOT NULL DEFAULT 1 CHECK (row_version > 0),
    UNIQUE (org_id, id),
    UNIQUE (org_id, request_key),
    FOREIGN KEY (org_id, created_by) REFERENCES app.members (org_id, id) ON DELETE RESTRICT
);
COMMENT ON TABLE app.batches IS '批次';

CREATE TABLE app.steps (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES app.organizations (id) ON DELETE RESTRICT,
    batch_id uuid NOT NULL,
    step_key text NOT NULL CHECK (btrim(step_key) <> ''),
    kind text NOT NULL CHECK (kind IN ('trend', 'link', 'upload', 'extract', 'generate', 'inspect', 'archive', 'compose', 'publish', 'reconcile', 'shop_sync', 'production')),
    executor text NOT NULL CHECK (executor IN ('cloud', 'local', 'human')),
    required_capability text CHECK (required_capability IN ('browser_read', 'browser_submit', 'extract', 'compose', 'recognize_text')),
    bound_device_id uuid,
    shop_id uuid,
    state text NOT NULL CHECK (state IN ('blocked', 'queued', 'running', 'succeeded', 'waiting_device', 'waiting_human', 'waiting_external', 'uncertain', 'failed', 'cancelled')),
    priority int NOT NULL DEFAULT 0,
    run_after timestamptz NOT NULL DEFAULT now(),
    generation bigint NOT NULL DEFAULT 0,
    input jsonb NOT NULL,
    result jsonb,
    last_error text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    row_version bigint NOT NULL DEFAULT 1 CHECK (row_version > 0),
    UNIQUE (org_id, id),
    UNIQUE (org_id, batch_id, step_key),
    UNIQUE (org_id, batch_id, id),
    UNIQUE (org_id, batch_id, id, shop_id),
    FOREIGN KEY (org_id, batch_id) REFERENCES app.batches (org_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (org_id, bound_device_id) REFERENCES app.devices (org_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (org_id, shop_id) REFERENCES app.shops (org_id, id) ON DELETE RESTRICT,
    CHECK (executor <> 'local' OR required_capability IS NOT NULL),
    CHECK (executor = 'local' OR (required_capability IS NULL AND bound_device_id IS NULL)),
    CHECK (required_capability <> 'browser_submit' OR shop_id IS NOT NULL),
    CHECK (generation >= 0)
);
COMMENT ON TABLE app.steps IS '任务步骤';

CREATE TABLE app.step_dependencies (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES app.organizations (id) ON DELETE RESTRICT,
    batch_id uuid NOT NULL,
    step_id uuid NOT NULL,
    requires_step_id uuid NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (org_id, id),
    UNIQUE (org_id, step_id, requires_step_id),
    FOREIGN KEY (org_id, batch_id) REFERENCES app.batches (org_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (org_id, batch_id, step_id) REFERENCES app.steps (org_id, batch_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (org_id, batch_id, requires_step_id) REFERENCES app.steps (org_id, batch_id, id) ON DELETE RESTRICT,
    CHECK (step_id <> requires_step_id)
);
COMMENT ON TABLE app.step_dependencies IS '步骤依赖';

CREATE TABLE app.step_attempts (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES app.organizations (id) ON DELETE RESTRICT,
    step_id uuid NOT NULL,
    attempt_no bigint NOT NULL CHECK (attempt_no > 0),
    device_id uuid,
    worker_key text,
    operator_id uuid,
    lease_digest bytea,
    lease_until timestamptz,
    heartbeat_at timestamptz,
    state text NOT NULL CHECK (state IN ('running', 'succeeded', 'failed', 'expired', 'cancelled', 'uncertain')),
    started_at timestamptz NOT NULL,
    ended_at timestamptz,
    result_hash bytea,
    error_code text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    row_version bigint NOT NULL DEFAULT 1 CHECK (row_version > 0),
    UNIQUE (org_id, id),
    UNIQUE (org_id, step_id, attempt_no),
    FOREIGN KEY (org_id, step_id) REFERENCES app.steps (org_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (org_id, device_id) REFERENCES app.devices (org_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (org_id, operator_id) REFERENCES app.members (org_id, id) ON DELETE RESTRICT,
    CHECK (num_nonnulls(device_id, worker_key, operator_id) = 1),
    CHECK (operator_id IS NOT NULL OR (lease_digest IS NOT NULL AND lease_until IS NOT NULL)),
    CHECK (ended_at IS NULL OR ended_at >= started_at)
);
COMMENT ON TABLE app.step_attempts IS '执行尝试';

CREATE TABLE app.outbox_events (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES app.organizations (id) ON DELETE RESTRICT,
    step_id uuid NOT NULL,
    event_key text NOT NULL CHECK (btrim(event_key) <> ''),
    kind text NOT NULL CHECK (btrim(kind) <> ''),
    payload jsonb NOT NULL,
    available_at timestamptz NOT NULL DEFAULT now(),
    locked_until timestamptz,
    claim_key uuid,
    send_count int NOT NULL DEFAULT 0,
    sent_at timestamptz,
    last_error text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    row_version bigint NOT NULL DEFAULT 1 CHECK (row_version > 0),
    UNIQUE (org_id, id),
    UNIQUE (org_id, event_key),
    FOREIGN KEY (org_id, step_id) REFERENCES app.steps (org_id, id) ON DELETE RESTRICT,
    CHECK (send_count >= 0),
    CHECK ((locked_until IS NULL) = (claim_key IS NULL))
);
COMMENT ON TABLE app.outbox_events IS '待投递事件';

-- +goose Down
-- 只允许回退空表，已有业务数据时必须通过前向迁移修复。
LOCK TABLE app.batches, app.steps, app.step_dependencies, app.step_attempts, app.outbox_events IN ACCESS EXCLUSIVE MODE;
-- +goose StatementBegin
DO $$
BEGIN
    IF EXISTS (SELECT FROM app.batches)
       OR EXISTS (SELECT FROM app.steps)
       OR EXISTS (SELECT FROM app.step_dependencies)
       OR EXISTS (SELECT FROM app.step_attempts)
       OR EXISTS (SELECT FROM app.outbox_events) THEN
        RAISE EXCEPTION '该组业务表已有数据，拒绝删表回滚';
    END IF;
END $$;
-- +goose StatementEnd
DROP TABLE app.outbox_events RESTRICT;
DROP TABLE app.step_attempts RESTRICT;
DROP TABLE app.step_dependencies RESTRICT;
DROP TABLE app.steps RESTRICT;
DROP TABLE app.batches RESTRICT;

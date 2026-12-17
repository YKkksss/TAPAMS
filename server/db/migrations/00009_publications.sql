-- +goose Up
-- 外部操作与发布。

CREATE TABLE app.external_calls (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES app.organizations (id) ON DELETE RESTRICT,
    step_attempt_id uuid NOT NULL,
    integration_id uuid,
    channel text NOT NULL CHECK (channel IN ('api', 'browser')),
    operation text NOT NULL CHECK (btrim(operation) <> ''),
    operation_key text NOT NULL CHECK (btrim(operation_key) <> ''),
    request_hash bytea NOT NULL,
    provider_task_id text,
    state text NOT NULL CHECK (state IN ('prepared', 'submitted', 'accepted', 'succeeded', 'failed', 'uncertain')),
    prepared_at timestamptz NOT NULL,
    sent_at timestamptz,
    ended_at timestamptz,
    response_summary jsonb,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    row_version bigint NOT NULL DEFAULT 1 CHECK (row_version > 0),
    UNIQUE (org_id, id),
    UNIQUE (org_id, operation_key),
    FOREIGN KEY (org_id, step_attempt_id) REFERENCES app.step_attempts (org_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (org_id, integration_id) REFERENCES app.integrations (org_id, id) ON DELETE RESTRICT,
    CHECK (channel <> 'api' OR integration_id IS NOT NULL)
);
COMMENT ON TABLE app.external_calls IS '外部调用';

CREATE TABLE app.usage_events (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES app.organizations (id) ON DELETE RESTRICT,
    call_id uuid NOT NULL,
    event_key text NOT NULL CHECK (btrim(event_key) <> ''),
    metric text NOT NULL CHECK (btrim(metric) <> ''),
    quantity numeric(18,4) NOT NULL,
    unit text NOT NULL CHECK (btrim(unit) <> ''),
    amount numeric(18,4),
    currency text CHECK (currency ~ '^[A-Z]{3}$'),
    occurred_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (org_id, id),
    UNIQUE (org_id, call_id, event_key),
    FOREIGN KEY (org_id, call_id) REFERENCES app.external_calls (org_id, id) ON DELETE RESTRICT,
    CHECK ((amount IS NULL) = (currency IS NULL)),
    CHECK (quantity >= 0 AND quantity <> 'NaN'),
    CHECK (amount >= 0 AND amount <> 'NaN')
);
COMMENT ON TABLE app.usage_events IS '用量事件';

CREATE TABLE app.publications (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES app.organizations (id) ON DELETE RESTRICT,
    batch_id uuid NOT NULL,
    product_id uuid NOT NULL,
    shop_id uuid NOT NULL,
    step_id uuid NOT NULL,
    state text NOT NULL CHECK (state IN ('queued', 'submitting', 'accepted', 'reviewing', 'published', 'failed', 'uncertain', 'cancelled')),
    platform_item_id text,
    shop_snapshot jsonb NOT NULL,
    last_observed_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    row_version bigint NOT NULL DEFAULT 1 CHECK (row_version > 0),
    UNIQUE (org_id, id),
    UNIQUE (org_id, batch_id, product_id, shop_id),
    UNIQUE (org_id, step_id),
    FOREIGN KEY (org_id, batch_id) REFERENCES app.batches (org_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (org_id, product_id) REFERENCES app.products (org_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (org_id, shop_id) REFERENCES app.shops (org_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (org_id, batch_id, step_id, shop_id) REFERENCES app.steps (org_id, batch_id, id, shop_id) ON DELETE RESTRICT
);
COMMENT ON TABLE app.publications IS '逐店发布';

CREATE TABLE app.publication_attempts (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES app.organizations (id) ON DELETE RESTRICT,
    publication_id uuid NOT NULL,
    attempt_no int NOT NULL CHECK (attempt_no > 0),
    call_id uuid NOT NULL,
    request_snapshot jsonb NOT NULL,
    payload_hash bytea NOT NULL,
    state text NOT NULL CHECK (state IN ('queued', 'submitting', 'accepted', 'reviewing', 'published', 'failed', 'uncertain', 'cancelled')),
    requested_by uuid,
    finished_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    row_version bigint NOT NULL DEFAULT 1 CHECK (row_version > 0),
    UNIQUE (org_id, id),
    UNIQUE (org_id, publication_id, attempt_no),
    UNIQUE (org_id, call_id),
    FOREIGN KEY (org_id, publication_id) REFERENCES app.publications (org_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (org_id, call_id) REFERENCES app.external_calls (org_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (org_id, requested_by) REFERENCES app.members (org_id, id) ON DELETE RESTRICT
);
COMMENT ON TABLE app.publication_attempts IS '发布尝试';

CREATE TABLE app.publication_receipts (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES app.organizations (id) ON DELETE RESTRICT,
    attempt_id uuid NOT NULL,
    event_key text NOT NULL CHECK (btrim(event_key) <> ''),
    source text NOT NULL CHECK (source IN ('api', 'query', 'browser', 'manual')),
    provider_state text NOT NULL CHECK (btrim(provider_state) <> ''),
    mapped_state text NOT NULL CHECK (mapped_state IN ('queued', 'submitting', 'accepted', 'reviewing', 'published', 'failed', 'uncertain', 'cancelled')),
    platform_item_id text,
    reason_code text,
    reason_text text,
    observed_at timestamptz NOT NULL,
    evidence jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (org_id, id),
    UNIQUE (org_id, attempt_id, event_key),
    FOREIGN KEY (org_id, attempt_id) REFERENCES app.publication_attempts (org_id, id) ON DELETE RESTRICT
);
COMMENT ON TABLE app.publication_receipts IS '发布回执';

-- +goose Down
-- 只允许回退空表，已有业务数据时必须通过前向迁移修复。
LOCK TABLE app.external_calls, app.usage_events, app.publications, app.publication_attempts, app.publication_receipts IN ACCESS EXCLUSIVE MODE;
-- +goose StatementBegin
DO $$
BEGIN
    IF EXISTS (SELECT FROM app.external_calls)
       OR EXISTS (SELECT FROM app.usage_events)
       OR EXISTS (SELECT FROM app.publications)
       OR EXISTS (SELECT FROM app.publication_attempts)
       OR EXISTS (SELECT FROM app.publication_receipts) THEN
        RAISE EXCEPTION '该组业务表已有数据，拒绝删表回滚';
    END IF;
END $$;
-- +goose StatementEnd
DROP TABLE app.publication_receipts RESTRICT;
DROP TABLE app.publication_attempts RESTRICT;
DROP TABLE app.publications RESTRICT;
DROP TABLE app.usage_events RESTRICT;
DROP TABLE app.external_calls RESTRICT;

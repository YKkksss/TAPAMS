-- +goose Up
-- 合规、审核与发号。

CREATE TABLE app.inspection_policies (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES app.organizations (id) ON DELETE RESTRICT,
    version_no int NOT NULL CHECK (version_no > 0),
    check_enabled boolean NOT NULL,
    ip_enabled boolean NOT NULL,
    ip_integration_id uuid,
    rule_set_version int NOT NULL CHECK (rule_set_version > 0),
    scope jsonb NOT NULL,
    created_by uuid NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (org_id, id),
    UNIQUE (org_id, version_no),
    FOREIGN KEY (org_id, ip_integration_id) REFERENCES app.integrations (org_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (org_id, created_by) REFERENCES app.members (org_id, id) ON DELETE RESTRICT
);
COMMENT ON TABLE app.inspection_policies IS '检查策略';

CREATE TABLE app.risk_terms (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES app.organizations (id) ON DELETE RESTRICT,
    rule_set_version int NOT NULL CHECK (rule_set_version > 0),
    language text NOT NULL CHECK (btrim(language) <> ''),
    normalized_term text NOT NULL CHECK (btrim(normalized_term) <> ''),
    action text NOT NULL CHECK (action IN ('warn', 'block')),
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (org_id, id),
    UNIQUE (org_id, rule_set_version, language, normalized_term)
);
COMMENT ON TABLE app.risk_terms IS '风险词';

CREATE TABLE app.inspections (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES app.organizations (id) ON DELETE RESTRICT,
    design_version_id uuid NOT NULL,
    policy_id uuid NOT NULL,
    step_id uuid NOT NULL,
    target text NOT NULL CHECK (target IN ('front', 'back', 'whole')),
    kind text NOT NULL CHECK (kind IN ('quality', 'text', 'professional_ip')),
    state text NOT NULL CHECK (state IN ('pending', 'running', 'skipped', 'clear', 'flagged', 'error')),
    evidence jsonb NOT NULL,
    finished_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    row_version bigint NOT NULL DEFAULT 1 CHECK (row_version > 0),
    UNIQUE (org_id, id),
    UNIQUE (org_id, step_id, target, kind),
    FOREIGN KEY (org_id, design_version_id) REFERENCES app.design_versions (org_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (org_id, policy_id) REFERENCES app.inspection_policies (org_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (org_id, step_id) REFERENCES app.steps (org_id, id) ON DELETE RESTRICT
);
COMMENT ON TABLE app.inspections IS '检查记录';

CREATE TABLE app.reviews (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES app.organizations (id) ON DELETE RESTRICT,
    design_version_id uuid NOT NULL,
    reviewer_id uuid NOT NULL,
    decision text NOT NULL CHECK (decision IN ('approve', 'reject')),
    reason text,
    evidence_snapshot jsonb NOT NULL,
    request_key text NOT NULL CHECK (btrim(request_key) <> ''),
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (org_id, id),
    UNIQUE (org_id, request_key),
    UNIQUE (org_id, design_version_id),
    UNIQUE (org_id, id, design_version_id),
    FOREIGN KEY (org_id, design_version_id) REFERENCES app.design_versions (org_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (org_id, reviewer_id) REFERENCES app.members (org_id, id) ON DELETE RESTRICT
);
COMMENT ON TABLE app.reviews IS '人工审核';

CREATE TABLE app.print_sequences (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES app.organizations (id) ON DELETE RESTRICT,
    series_key text NOT NULL CHECK (btrim(series_key) <> ''),
    next_value numeric(38,0) NOT NULL,
    min_width smallint NOT NULL,
    enabled boolean NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    row_version bigint NOT NULL DEFAULT 1 CHECK (row_version > 0),
    UNIQUE (org_id, id),
    UNIQUE (org_id, series_key),
    CHECK (next_value >= 0 AND next_value <> 'NaN'),
    CHECK (min_width >= 0)
);
COMMENT ON TABLE app.print_sequences IS '发号序列';

CREATE TABLE app.print_codes (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES app.organizations (id) ON DELETE RESTRICT,
    code text NOT NULL CHECK (btrim(code) <> ''),
    design_version_id uuid NOT NULL,
    review_id uuid NOT NULL,
    sequence_id uuid,
    issued_at timestamptz NOT NULL,
    retired_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    row_version bigint NOT NULL DEFAULT 1 CHECK (row_version > 0),
    UNIQUE (org_id, id),
    UNIQUE (org_id, code),
    UNIQUE (org_id, design_version_id),
    UNIQUE (org_id, review_id),
    FOREIGN KEY (org_id, design_version_id) REFERENCES app.design_versions (org_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (org_id, review_id, design_version_id) REFERENCES app.reviews (org_id, id, design_version_id) ON DELETE RESTRICT,
    FOREIGN KEY (org_id, sequence_id) REFERENCES app.print_sequences (org_id, id) ON DELETE RESTRICT,
    CHECK (code ~ '^[0-9]+$')
);
COMMENT ON TABLE app.print_codes IS '印花编号';

-- +goose Down
-- 只允许回退空表，已有业务数据时必须通过前向迁移修复。
LOCK TABLE app.inspection_policies, app.risk_terms, app.inspections, app.reviews, app.print_sequences, app.print_codes IN ACCESS EXCLUSIVE MODE;
-- +goose StatementBegin
DO $$
BEGIN
    IF EXISTS (SELECT FROM app.inspection_policies)
       OR EXISTS (SELECT FROM app.risk_terms)
       OR EXISTS (SELECT FROM app.inspections)
       OR EXISTS (SELECT FROM app.reviews)
       OR EXISTS (SELECT FROM app.print_sequences)
       OR EXISTS (SELECT FROM app.print_codes) THEN
        RAISE EXCEPTION '该组业务表已有数据，拒绝删表回滚';
    END IF;
END $$;
-- +goose StatementEnd
DROP TABLE app.print_codes RESTRICT;
DROP TABLE app.print_sequences RESTRICT;
DROP TABLE app.reviews RESTRICT;
DROP TABLE app.inspections RESTRICT;
DROP TABLE app.risk_terms RESTRICT;
DROP TABLE app.inspection_policies RESTRICT;

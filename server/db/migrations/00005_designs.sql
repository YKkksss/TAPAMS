-- +goose Up
-- 来源及印花。

CREATE TABLE app.collection_rules (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES app.organizations (id) ON DELETE RESTRICT,
    platform text NOT NULL CHECK (btrim(platform) <> ''),
    market text NOT NULL CHECK (btrim(market) <> ''),
    integration_id uuid NOT NULL,
    schedule text NOT NULL CHECK (btrim(schedule) <> ''),
    timezone text NOT NULL CHECK (btrim(timezone) <> ''),
    filters jsonb NOT NULL,
    next_run_at timestamptz,
    enabled boolean NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    row_version bigint NOT NULL DEFAULT 1 CHECK (row_version > 0),
    UNIQUE (org_id, id),
    FOREIGN KEY (org_id, integration_id) REFERENCES app.integrations (org_id, id) ON DELETE RESTRICT
);
COMMENT ON TABLE app.collection_rules IS '采集规则';

CREATE TABLE app.source_items (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES app.organizations (id) ON DELETE RESTRICT,
    channel text NOT NULL CHECK (channel IN ('trend', 'link', 'upload')),
    source_key text NOT NULL CHECK (btrim(source_key) <> ''),
    platform text,
    external_item_id text,
    source_url text,
    rule_id uuid,
    batch_id uuid NOT NULL,
    route text NOT NULL CHECK (route IN ('extract', 'direct', 'generate')),
    captured_at timestamptz NOT NULL,
    metadata jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (org_id, id),
    UNIQUE (org_id, source_key),
    FOREIGN KEY (org_id, rule_id) REFERENCES app.collection_rules (org_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (org_id, batch_id) REFERENCES app.batches (org_id, id) ON DELETE RESTRICT
);
COMMENT ON TABLE app.source_items IS '素材来源';

CREATE TABLE app.source_images (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES app.organizations (id) ON DELETE RESTRICT,
    source_id uuid NOT NULL,
    asset_id uuid NOT NULL,
    role text NOT NULL CHECK (role IN ('reference', 'front', 'back', 'print_art', 'other')),
    sort_no int NOT NULL,
    group_key text,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (org_id, id),
    UNIQUE (org_id, source_id, sort_no),
    FOREIGN KEY (org_id, source_id) REFERENCES app.source_items (org_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (org_id, asset_id) REFERENCES app.assets (org_id, id) ON DELETE RESTRICT
);
COMMENT ON TABLE app.source_images IS '来源图片';

CREATE TABLE app.designs (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES app.organizations (id) ON DELETE RESTRICT,
    source_id uuid NOT NULL,
    origin text NOT NULL CHECK (origin IN ('extracted', 'uploaded', 'generated')),
    label text,
    archived_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    row_version bigint NOT NULL DEFAULT 1 CHECK (row_version > 0),
    UNIQUE (org_id, id),
    FOREIGN KEY (org_id, source_id) REFERENCES app.source_items (org_id, id) ON DELETE RESTRICT
);
COMMENT ON TABLE app.designs IS '图案';

CREATE TABLE app.design_versions (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES app.organizations (id) ON DELETE RESTRICT,
    design_id uuid NOT NULL,
    version_no int NOT NULL CHECK (version_no > 0),
    face_mode text NOT NULL CHECK (face_mode IN ('front', 'back', 'pair')),
    state text NOT NULL CHECK (state IN ('draft', 'ready', 'in_review', 'approved', 'rejected', 'retired')),
    frozen_at timestamptz,
    created_by uuid,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    row_version bigint NOT NULL DEFAULT 1 CHECK (row_version > 0),
    UNIQUE (org_id, id),
    UNIQUE (org_id, design_id, version_no),
    UNIQUE (org_id, id, face_mode),
    FOREIGN KEY (org_id, design_id) REFERENCES app.designs (org_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (org_id, created_by) REFERENCES app.members (org_id, id) ON DELETE RESTRICT
);
COMMENT ON TABLE app.design_versions IS '印花版本';

CREATE TABLE app.design_faces (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES app.organizations (id) ON DELETE RESTRICT,
    design_version_id uuid NOT NULL,
    side text NOT NULL CHECK (side IN ('front', 'back')),
    art_asset_id uuid NOT NULL,
    reference_image_id uuid,
    placement jsonb,
    quality jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    row_version bigint NOT NULL DEFAULT 1 CHECK (row_version > 0),
    UNIQUE (org_id, id),
    UNIQUE (org_id, design_version_id, side),
    FOREIGN KEY (org_id, design_version_id) REFERENCES app.design_versions (org_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (org_id, art_asset_id) REFERENCES app.assets (org_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (org_id, reference_image_id) REFERENCES app.source_images (org_id, id) ON DELETE RESTRICT
);
COMMENT ON TABLE app.design_faces IS '印面';

CREATE TABLE app.generation_jobs (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES app.organizations (id) ON DELETE RESTRICT,
    input_version_id uuid NOT NULL,
    step_id uuid NOT NULL,
    integration_id uuid NOT NULL,
    requested_count smallint NOT NULL,
    face_mode text NOT NULL CHECK (face_mode IN ('front', 'back', 'pair')),
    settings jsonb NOT NULL,
    state text NOT NULL CHECK (state IN ('queued', 'running', 'completed', 'partial', 'failed', 'uncertain', 'cancelled')),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    row_version bigint NOT NULL DEFAULT 1 CHECK (row_version > 0),
    UNIQUE (org_id, id),
    UNIQUE (org_id, step_id),
    FOREIGN KEY (org_id, input_version_id, face_mode) REFERENCES app.design_versions (org_id, id, face_mode) ON DELETE RESTRICT,
    FOREIGN KEY (org_id, step_id) REFERENCES app.steps (org_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (org_id, integration_id) REFERENCES app.integrations (org_id, id) ON DELETE RESTRICT,
    CHECK (requested_count BETWEEN 5 AND 10)
);
COMMENT ON TABLE app.generation_jobs IS '裂变任务';

CREATE TABLE app.generation_results (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES app.organizations (id) ON DELETE RESTRICT,
    job_id uuid NOT NULL,
    slot_no smallint NOT NULL,
    output_version_id uuid NOT NULL,
    state text NOT NULL CHECK (state IN ('partial', 'complete', 'invalid')),
    reason text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    row_version bigint NOT NULL DEFAULT 1 CHECK (row_version > 0),
    UNIQUE (org_id, id),
    UNIQUE (org_id, job_id, slot_no),
    UNIQUE (org_id, output_version_id),
    FOREIGN KEY (org_id, job_id) REFERENCES app.generation_jobs (org_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (org_id, output_version_id) REFERENCES app.design_versions (org_id, id) ON DELETE RESTRICT,
    CHECK (slot_no BETWEEN 1 AND 10)
);
COMMENT ON TABLE app.generation_results IS '裂变候选';

-- +goose Down
-- 只允许回退空表，已有业务数据时必须通过前向迁移修复。
LOCK TABLE app.collection_rules, app.source_items, app.source_images, app.designs, app.design_versions, app.design_faces, app.generation_jobs, app.generation_results IN ACCESS EXCLUSIVE MODE;
-- +goose StatementBegin
DO $$
BEGIN
    IF EXISTS (SELECT FROM app.collection_rules)
       OR EXISTS (SELECT FROM app.source_items)
       OR EXISTS (SELECT FROM app.source_images)
       OR EXISTS (SELECT FROM app.designs)
       OR EXISTS (SELECT FROM app.design_versions)
       OR EXISTS (SELECT FROM app.design_faces)
       OR EXISTS (SELECT FROM app.generation_jobs)
       OR EXISTS (SELECT FROM app.generation_results) THEN
        RAISE EXCEPTION '该组业务表已有数据，拒绝删表回滚';
    END IF;
END $$;
-- +goose StatementEnd
DROP TABLE app.generation_results RESTRICT;
DROP TABLE app.generation_jobs RESTRICT;
DROP TABLE app.design_faces RESTRICT;
DROP TABLE app.design_versions RESTRICT;
DROP TABLE app.designs RESTRICT;
DROP TABLE app.source_images RESTRICT;
DROP TABLE app.source_items RESTRICT;
DROP TABLE app.collection_rules RESTRICT;

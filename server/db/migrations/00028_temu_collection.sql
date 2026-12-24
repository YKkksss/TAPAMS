-- +goose Up
-- Temu 妙手插件采集批次和统一商品记录。
CREATE TABLE app.temu_collection_runs (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES app.organizations(id) ON DELETE RESTRICT,
    browser_key text NOT NULL CHECK (btrim(browser_key) <> ''),
    keyword text NOT NULL DEFAULT '',
    region text NOT NULL DEFAULT '',
    target_count int NOT NULL DEFAULT 5 CHECK (target_count > 0 AND target_count <= 100),
    state text NOT NULL CHECK (state IN ('queued','running','succeeded','partial_failed','failed','paused','cancelled')),
    total_count int NOT NULL DEFAULT 0 CHECK (total_count >= 0),
    new_count int NOT NULL DEFAULT 0 CHECK (new_count >= 0),
    skipped_count int NOT NULL DEFAULT 0 CHECK (skipped_count >= 0),
    failed_count int NOT NULL DEFAULT 0 CHECK (failed_count >= 0),
    last_error text,
    created_by uuid NOT NULL,
    started_at timestamptz,
    finished_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    row_version bigint NOT NULL DEFAULT 1 CHECK (row_version > 0),
    UNIQUE (org_id, id),
    FOREIGN KEY (org_id, created_by) REFERENCES app.members(org_id, id) ON DELETE RESTRICT
);

CREATE TABLE app.temu_items (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES app.organizations(id) ON DELETE RESTRICT,
    platform text NOT NULL DEFAULT 'temu' CHECK (platform='temu'),
    channel text NOT NULL DEFAULT 'miaoshou_plugin' CHECK (channel='miaoshou_plugin'),
    source_item_id text NOT NULL CHECK (btrim(source_item_id) <> ''),
    title text NOT NULL DEFAULT '',
    source_url text NOT NULL DEFAULT '',
    region text NOT NULL DEFAULT '',
    keyword text NOT NULL DEFAULT '',
    collection_box_detail_id text NOT NULL DEFAULT '',
    status text NOT NULL CHECK (status IN ('candidate','submitted_to_plugin','waiting_collection_box','fetching_detail','downloading_images','completed','failed','needs_review')),
    match_method text NOT NULL DEFAULT '',
    match_confidence numeric(5,4),
    payload jsonb NOT NULL DEFAULT '{}'::jsonb,
    detail jsonb NOT NULL DEFAULT '{}'::jsonb,
    image_urls jsonb NOT NULL DEFAULT '[]'::jsonb,
    last_error text,
    failure_count int NOT NULL DEFAULT 0 CHECK (failure_count >= 0),
    first_seen_at timestamptz NOT NULL DEFAULT now(),
    last_seen_at timestamptz NOT NULL DEFAULT now(),
    collected_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (org_id, id),
    UNIQUE (org_id, platform, source_item_id)
);

CREATE INDEX ix_temu_runs_org_created ON app.temu_collection_runs(org_id, created_at DESC, id DESC);
CREATE INDEX ix_temu_items_org_seen ON app.temu_items(org_id, last_seen_at DESC, id DESC);
CREATE INDEX ix_temu_items_status ON app.temu_items(org_id, status);
CREATE INDEX ix_temu_items_box_id ON app.temu_items(org_id, collection_box_detail_id);

ALTER TABLE app.temu_collection_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.temu_collection_runs FORCE ROW LEVEL SECURITY;
ALTER TABLE app.temu_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.temu_items FORCE ROW LEVEL SECURITY;
CREATE POLICY org_scope ON app.temu_collection_runs USING (org_id=NULLIF(current_setting('app.org_id',true),'')::uuid);
CREATE POLICY org_scope ON app.temu_items USING (org_id=NULLIF(current_setting('app.org_id',true),'')::uuid);
GRANT SELECT, INSERT, UPDATE ON app.temu_collection_runs TO tapams_api;
GRANT SELECT, INSERT, UPDATE ON app.temu_items TO tapams_api;
GRANT SELECT, INSERT, UPDATE ON app.temu_collection_runs TO tapams_worker;
GRANT SELECT, INSERT, UPDATE ON app.temu_items TO tapams_worker;

-- +goose Down
DROP TABLE app.temu_items;
DROP TABLE app.temu_collection_runs;

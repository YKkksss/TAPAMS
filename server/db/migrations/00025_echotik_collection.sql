-- +goose Up
-- EchoTik 采集策略、运行批次和商品采集记录。
CREATE TABLE app.echotik_strategies (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES app.organizations(id) ON DELETE RESTRICT,
    name text NOT NULL CHECK (btrim(name) <> ''),
    provider text NOT NULL DEFAULT 'echotik' CHECK (provider='echotik'),
    config jsonb NOT NULL,
    enabled boolean NOT NULL DEFAULT true,
    created_by uuid NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    row_version bigint NOT NULL DEFAULT 1 CHECK (row_version > 0),
    UNIQUE (org_id, id),
    FOREIGN KEY (org_id, created_by) REFERENCES app.members(org_id, id) ON DELETE RESTRICT
);

CREATE TABLE app.echotik_collection_runs (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES app.organizations(id) ON DELETE RESTRICT,
    strategy_id uuid NOT NULL,
    config jsonb NOT NULL,
    state text NOT NULL CHECK (state IN ('queued','running','succeeded','partial_failed','failed')),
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
    FOREIGN KEY (org_id, strategy_id) REFERENCES app.echotik_strategies(org_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (org_id, created_by) REFERENCES app.members(org_id, id) ON DELETE RESTRICT
);

CREATE TABLE app.echotik_items (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES app.organizations(id) ON DELETE RESTRICT,
    provider text NOT NULL DEFAULT 'echotik' CHECK (provider='echotik'),
    external_product_id text NOT NULL CHECK (btrim(external_product_id) <> ''),
    product_name text NOT NULL DEFAULT '',
    region text NOT NULL DEFAULT '',
    category_key text NOT NULL DEFAULT '',
    keyword text NOT NULL DEFAULT '',
    board text NOT NULL DEFAULT '',
    rank_no int,
    status text NOT NULL CHECK (status IN ('candidate','processing','success','failed')),
    payload jsonb NOT NULL DEFAULT '{}'::jsonb,
    detail jsonb NOT NULL DEFAULT '{}'::jsonb,
    image_urls jsonb NOT NULL DEFAULT '[]'::jsonb,
    last_error text,
    first_seen_at timestamptz NOT NULL DEFAULT now(),
    last_seen_at timestamptz NOT NULL DEFAULT now(),
    collected_at timestamptz,
    UNIQUE (org_id, id),
    UNIQUE (org_id, provider, external_product_id)
);

CREATE INDEX ix_echotik_runs_org_created ON app.echotik_collection_runs(org_id, created_at DESC, id DESC);
CREATE INDEX ix_echotik_items_org_seen ON app.echotik_items(org_id, last_seen_at DESC, id DESC);
CREATE INDEX ix_echotik_items_status ON app.echotik_items(org_id, status);

ALTER TABLE app.echotik_strategies ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.echotik_strategies FORCE ROW LEVEL SECURITY;
ALTER TABLE app.echotik_collection_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.echotik_collection_runs FORCE ROW LEVEL SECURITY;
ALTER TABLE app.echotik_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.echotik_items FORCE ROW LEVEL SECURITY;
CREATE POLICY org_scope ON app.echotik_strategies USING (org_id=NULLIF(current_setting('app.org_id',true),'')::uuid);
CREATE POLICY org_scope ON app.echotik_collection_runs USING (org_id=NULLIF(current_setting('app.org_id',true),'')::uuid);
CREATE POLICY org_scope ON app.echotik_items USING (org_id=NULLIF(current_setting('app.org_id',true),'')::uuid);
GRANT SELECT, INSERT, UPDATE ON app.echotik_strategies TO tapams_api;
GRANT SELECT, INSERT, UPDATE ON app.echotik_collection_runs TO tapams_api;
GRANT SELECT, INSERT, UPDATE ON app.echotik_items TO tapams_api;
GRANT SELECT, INSERT, UPDATE ON app.echotik_strategies TO tapams_worker;
GRANT SELECT, INSERT, UPDATE ON app.echotik_collection_runs TO tapams_worker;
GRANT SELECT, INSERT, UPDATE ON app.echotik_items TO tapams_worker;

-- +goose Down
DROP TABLE app.echotik_items;
DROP TABLE app.echotik_collection_runs;
DROP TABLE app.echotik_strategies;

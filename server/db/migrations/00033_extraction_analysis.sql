-- +goose Up
-- 抠图前置分析的独立审计记录。该表只记录本地工作台的分析过程，
-- 不修改任何第三方平台数据。
CREATE TABLE app.extraction_analyses (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES app.organizations (id) ON DELETE RESTRICT,
    source_id uuid NOT NULL,
    asset_id uuid NOT NULL,
    product_id text NOT NULL,
    layout text NOT NULL CHECK (layout IN ('single', 'front_back', 'multi_panel', 'unknown')),
    status text NOT NULL CHECK (status IN ('succeeded', 'needs_review', 'failed')),
    analysis jsonb,
    reason text,
    model text NOT NULL,
    prompt_version text NOT NULL,
    width_px int CHECK (width_px IS NULL OR width_px > 0),
    height_px int CHECK (height_px IS NULL OR height_px > 0),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (org_id, id)
);
CREATE INDEX extraction_analyses_source_idx ON app.extraction_analyses(org_id, source_id, created_at DESC);
CREATE INDEX extraction_analyses_product_idx ON app.extraction_analyses(org_id, product_id, created_at DESC);
COMMENT ON TABLE app.extraction_analyses IS 'AI 抠图前置布局、衣服区域和印花定位分析记录';

-- +goose Down
DROP TABLE app.extraction_analyses;

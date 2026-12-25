-- +goose Up
-- 妙手 TK 采集箱创建阶段。此表不表示平台已上架，只记录采集箱资料创建结果。

CREATE TABLE app.collect_box_items (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES app.organizations (id) ON DELETE RESTRICT,
    draft_id uuid NOT NULL,
    shop_id uuid NOT NULL,
    request_key text NOT NULL CHECK (btrim(request_key) <> ''),
    request_hash bytea NOT NULL,
    state text NOT NULL CHECK (state IN ('submitting', 'created', 'failed', 'uncertain')),
    detail_id text,
    request_snapshot jsonb NOT NULL,
    response_snapshot jsonb,
    last_error text,
    created_by uuid,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    row_version bigint NOT NULL DEFAULT 1 CHECK (row_version > 0),
    UNIQUE (org_id, id),
    UNIQUE (org_id, request_key),
    FOREIGN KEY (org_id, draft_id) REFERENCES app.products (org_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (org_id, shop_id) REFERENCES app.shops (org_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (org_id, created_by) REFERENCES app.members (org_id, id) ON DELETE RESTRICT
);
COMMENT ON TABLE app.collect_box_items IS '妙手采集箱创建记录，不等同于平台已上架';
CREATE INDEX ix_collect_box_items_shop ON app.collect_box_items (org_id, shop_id, updated_at DESC);
CREATE INDEX ix_collect_box_items_draft ON app.collect_box_items (org_id, draft_id, updated_at DESC);

-- +goose Down
DROP TABLE app.collect_box_items;

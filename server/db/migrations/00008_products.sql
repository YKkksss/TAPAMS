-- +goose Up
-- 商品与规格。

CREATE TABLE app.styles (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES app.organizations (id) ON DELETE RESTRICT,
    style_code text NOT NULL CHECK (btrim(style_code) <> ''),
    name text NOT NULL CHECK (btrim(name) <> ''),
    archived_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    row_version bigint NOT NULL DEFAULT 1 CHECK (row_version > 0),
    UNIQUE (org_id, id),
    UNIQUE (org_id, style_code),
    CHECK (style_code ~ '^[^+@]+$')
);
COMMENT ON TABLE app.styles IS '款式';

CREATE TABLE app.style_versions (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES app.organizations (id) ON DELETE RESTRICT,
    style_id uuid NOT NULL,
    version_no int NOT NULL CHECK (version_no > 0),
    platform text NOT NULL CHECK (btrim(platform) <> ''),
    site text NOT NULL CHECK (btrim(site) <> ''),
    category_id text NOT NULL CHECK (btrim(category_id) <> ''),
    price numeric(18,4) NOT NULL CHECK (price >= 0 AND price <> 'NaN'),
    currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
    weight_g int NOT NULL,
    logistics jsonb NOT NULL,
    attributes jsonb NOT NULL,
    schema_version text NOT NULL CHECK (btrim(schema_version) <> ''),
    frozen_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    row_version bigint NOT NULL DEFAULT 1 CHECK (row_version > 0),
    UNIQUE (org_id, id),
    UNIQUE (org_id, style_id, version_no),
    FOREIGN KEY (org_id, style_id) REFERENCES app.styles (org_id, id) ON DELETE RESTRICT,
    CHECK (weight_g > 0)
);
COMMENT ON TABLE app.style_versions IS '款式版本';

CREATE TABLE app.variants (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES app.organizations (id) ON DELETE RESTRICT,
    style_id uuid NOT NULL,
    color_code text NOT NULL CHECK (btrim(color_code) <> ''),
    color_label text NOT NULL CHECK (btrim(color_label) <> ''),
    size_code text NOT NULL CHECK (btrim(size_code) <> ''),
    size_label text NOT NULL CHECK (btrim(size_label) <> ''),
    garment_code text NOT NULL CHECK (btrim(garment_code) <> ''),
    archived_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    row_version bigint NOT NULL DEFAULT 1 CHECK (row_version > 0),
    UNIQUE (org_id, id),
    UNIQUE (org_id, style_id, color_code, size_code),
    UNIQUE (org_id, garment_code),
    FOREIGN KEY (org_id, style_id) REFERENCES app.styles (org_id, id) ON DELETE RESTRICT,
    CHECK (color_code ~ '^[^+@]+$' AND size_code ~ '^[^+@]+$'),
    CHECK (garment_code ~ '^[^+@]+[+][^+@]+[+][^+@]+$')
);
COMMENT ON TABLE app.variants IS '颜色尺码规格';

CREATE TABLE app.template_sets (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES app.organizations (id) ON DELETE RESTRICT,
    style_id uuid NOT NULL,
    set_key text NOT NULL CHECK (btrim(set_key) <> ''),
    name text NOT NULL CHECK (btrim(name) <> ''),
    archived_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    row_version bigint NOT NULL DEFAULT 1 CHECK (row_version > 0),
    UNIQUE (org_id, id),
    UNIQUE (org_id, style_id, set_key),
    FOREIGN KEY (org_id, style_id) REFERENCES app.styles (org_id, id) ON DELETE RESTRICT
);
COMMENT ON TABLE app.template_sets IS '模板套系';

CREATE TABLE app.template_versions (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES app.organizations (id) ON DELETE RESTRICT,
    set_id uuid NOT NULL,
    version_no int NOT NULL CHECK (version_no > 0),
    layout_schema int NOT NULL CHECK (layout_schema > 0),
    frozen_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    row_version bigint NOT NULL DEFAULT 1 CHECK (row_version > 0),
    UNIQUE (org_id, id),
    UNIQUE (org_id, set_id, version_no),
    FOREIGN KEY (org_id, set_id) REFERENCES app.template_sets (org_id, id) ON DELETE RESTRICT
);
COMMENT ON TABLE app.template_versions IS '模板版本';

CREATE TABLE app.template_slots (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES app.organizations (id) ON DELETE RESTRICT,
    template_version_id uuid NOT NULL,
    slot_key text NOT NULL CHECK (btrim(slot_key) <> ''),
    kind text NOT NULL CHECK (kind IN ('main', 'sku', 'detail')),
    color_code text,
    sort_no int NOT NULL,
    base_asset_id uuid NOT NULL,
    regions jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    row_version bigint NOT NULL DEFAULT 1 CHECK (row_version > 0),
    UNIQUE (org_id, id),
    UNIQUE (org_id, template_version_id, slot_key),
    FOREIGN KEY (org_id, template_version_id) REFERENCES app.template_versions (org_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (org_id, base_asset_id) REFERENCES app.assets (org_id, id) ON DELETE RESTRICT
);
COMMENT ON TABLE app.template_slots IS '模板槽位';

CREATE TABLE app.title_rules (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES app.organizations (id) ON DELETE RESTRICT,
    rule_key text NOT NULL CHECK (btrim(rule_key) <> ''),
    version_no int NOT NULL CHECK (version_no > 0),
    locale text NOT NULL CHECK (btrim(locale) <> ''),
    phrases jsonb NOT NULL,
    patterns jsonb NOT NULL,
    restrictions jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (org_id, id),
    UNIQUE (org_id, rule_key, version_no)
);
COMMENT ON TABLE app.title_rules IS '标题规则';

CREATE TABLE app.products (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES app.organizations (id) ON DELETE RESTRICT,
    product_key uuid NOT NULL,
    version_no int NOT NULL CHECK (version_no > 0),
    batch_id uuid NOT NULL,
    style_version_id uuid NOT NULL,
    template_version_id uuid NOT NULL,
    print_code_id uuid NOT NULL,
    title_rule_id uuid NOT NULL,
    title_th text NOT NULL CHECK (btrim(title_th) <> ''),
    state text NOT NULL CHECK (state IN ('draft', 'rendering', 'ready', 'frozen', 'retired')),
    frozen_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    row_version bigint NOT NULL DEFAULT 1 CHECK (row_version > 0),
    UNIQUE (org_id, id),
    UNIQUE (org_id, product_key, version_no),
    FOREIGN KEY (org_id, batch_id) REFERENCES app.batches (org_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (org_id, style_version_id) REFERENCES app.style_versions (org_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (org_id, template_version_id) REFERENCES app.template_versions (org_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (org_id, print_code_id) REFERENCES app.print_codes (org_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (org_id, title_rule_id) REFERENCES app.title_rules (org_id, id) ON DELETE RESTRICT
);
COMMENT ON TABLE app.products IS '商品版本';

CREATE TABLE app.product_images (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES app.organizations (id) ON DELETE RESTRICT,
    product_id uuid NOT NULL,
    slot_id uuid NOT NULL,
    output_key text NOT NULL CHECK (btrim(output_key) <> ''),
    kind text NOT NULL CHECK (kind IN ('main', 'sku', 'detail')),
    color_code text,
    sort_no int NOT NULL,
    transform jsonb NOT NULL,
    asset_id uuid NOT NULL,
    validation jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    row_version bigint NOT NULL DEFAULT 1 CHECK (row_version > 0),
    UNIQUE (org_id, id),
    UNIQUE (org_id, product_id, output_key),
    FOREIGN KEY (org_id, product_id) REFERENCES app.products (org_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (org_id, slot_id) REFERENCES app.template_slots (org_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (org_id, asset_id) REFERENCES app.assets (org_id, id) ON DELETE RESTRICT
);
COMMENT ON TABLE app.product_images IS '商品图片';

CREATE TABLE app.production_skus (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES app.organizations (id) ON DELETE RESTRICT,
    variant_id uuid NOT NULL,
    print_code_id uuid NOT NULL,
    sku text NOT NULL CHECK (btrim(sku) <> ''),
    retired_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    row_version bigint NOT NULL DEFAULT 1 CHECK (row_version > 0),
    UNIQUE (org_id, id),
    UNIQUE (org_id, variant_id, print_code_id),
    UNIQUE (org_id, sku),
    FOREIGN KEY (org_id, variant_id) REFERENCES app.variants (org_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (org_id, print_code_id) REFERENCES app.print_codes (org_id, id) ON DELETE RESTRICT,
    CHECK (sku ~ '^[^+@]+[+][^+@]+[+][^+@]+[+]@[0-9]+$')
);
COMMENT ON TABLE app.production_skus IS '生产规格';

CREATE TABLE app.product_skus (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES app.organizations (id) ON DELETE RESTRICT,
    product_id uuid NOT NULL,
    production_sku_id uuid NOT NULL,
    price numeric(18,4) NOT NULL CHECK (price >= 0 AND price <> 'NaN'),
    currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
    sort_no int NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    row_version bigint NOT NULL DEFAULT 1 CHECK (row_version > 0),
    UNIQUE (org_id, id),
    UNIQUE (org_id, product_id, production_sku_id),
    FOREIGN KEY (org_id, product_id) REFERENCES app.products (org_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (org_id, production_sku_id) REFERENCES app.production_skus (org_id, id) ON DELETE RESTRICT
);
COMMENT ON TABLE app.product_skus IS '商品规格关联';

-- +goose Down
-- 只允许回退空表，已有业务数据时必须通过前向迁移修复。
LOCK TABLE app.styles, app.style_versions, app.variants, app.template_sets, app.template_versions, app.template_slots, app.title_rules, app.products, app.product_images, app.production_skus, app.product_skus IN ACCESS EXCLUSIVE MODE;
-- +goose StatementBegin
DO $$
BEGIN
    IF EXISTS (SELECT FROM app.styles)
       OR EXISTS (SELECT FROM app.style_versions)
       OR EXISTS (SELECT FROM app.variants)
       OR EXISTS (SELECT FROM app.template_sets)
       OR EXISTS (SELECT FROM app.template_versions)
       OR EXISTS (SELECT FROM app.template_slots)
       OR EXISTS (SELECT FROM app.title_rules)
       OR EXISTS (SELECT FROM app.products)
       OR EXISTS (SELECT FROM app.product_images)
       OR EXISTS (SELECT FROM app.production_skus)
       OR EXISTS (SELECT FROM app.product_skus) THEN
        RAISE EXCEPTION '该组业务表已有数据，拒绝删表回滚';
    END IF;
END $$;
-- +goose StatementEnd
DROP TABLE app.product_skus RESTRICT;
DROP TABLE app.production_skus RESTRICT;
DROP TABLE app.product_images RESTRICT;
DROP TABLE app.products RESTRICT;
DROP TABLE app.title_rules RESTRICT;
DROP TABLE app.template_slots RESTRICT;
DROP TABLE app.template_versions RESTRICT;
DROP TABLE app.template_sets RESTRICT;
DROP TABLE app.variants RESTRICT;
DROP TABLE app.style_versions RESTRICT;
DROP TABLE app.styles RESTRICT;

-- +goose Up
-- 第三方连接、店铺与文件。

CREATE TABLE app.integrations (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES app.organizations (id) ON DELETE RESTRICT,
    provider text NOT NULL CHECK (btrim(provider) <> ''),
    account_key text NOT NULL CHECK (btrim(account_key) <> ''),
    credential_ref text NOT NULL CHECK (btrim(credential_ref) <> ''),
    state text NOT NULL CHECK (state IN ('active', 'expired', 'revoked', 'unknown')),
    expires_at timestamptz,
    last_checked_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    row_version bigint NOT NULL DEFAULT 1 CHECK (row_version > 0),
    UNIQUE (org_id, id),
    UNIQUE (org_id, provider, account_key)
);
COMMENT ON TABLE app.integrations IS '第三方授权';

CREATE TABLE app.shops (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES app.organizations (id) ON DELETE RESTRICT,
    integration_id uuid NOT NULL,
    platform text NOT NULL CHECK (btrim(platform) <> ''),
    site text NOT NULL CHECK (btrim(site) <> ''),
    external_shop_id text NOT NULL CHECK (btrim(external_shop_id) <> ''),
    name text NOT NULL CHECK (btrim(name) <> ''),
    auth_state text NOT NULL CHECK (auth_state IN ('active', 'expired', 'revoked', 'unknown')),
    auth_expires_at timestamptz,
    last_synced_at timestamptz,
    removed_at timestamptz,
    removed_by uuid,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    row_version bigint NOT NULL DEFAULT 1 CHECK (row_version > 0),
    UNIQUE (org_id, id),
    UNIQUE (org_id, integration_id, platform, site, external_shop_id),
    FOREIGN KEY (org_id, integration_id) REFERENCES app.integrations (org_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (org_id, removed_by) REFERENCES app.members (org_id, id) ON DELETE RESTRICT
);
COMMENT ON TABLE app.shops IS '店铺';

CREATE TABLE app.device_shops (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES app.organizations (id) ON DELETE RESTRICT,
    device_id uuid NOT NULL,
    shop_id uuid NOT NULL,
    binding_key text NOT NULL CHECK (btrim(binding_key) <> ''),
    enabled boolean NOT NULL,
    verified_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    row_version bigint NOT NULL DEFAULT 1 CHECK (row_version > 0),
    UNIQUE (org_id, id),
    UNIQUE (org_id, device_id, shop_id),
    FOREIGN KEY (org_id, device_id) REFERENCES app.devices (org_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (org_id, shop_id) REFERENCES app.shops (org_id, id) ON DELETE RESTRICT
);
COMMENT ON TABLE app.device_shops IS '设备店铺绑定';

CREATE TABLE app.assets (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES app.organizations (id) ON DELETE RESTRICT,
    kind text NOT NULL CHECK (kind IN ('source', 'print_art', 'template', 'main', 'sku', 'detail', 'archive_template', 'archive_export', 'manual_evidence')),
    bucket text NOT NULL CHECK (btrim(bucket) <> ''),
    object_key text NOT NULL CHECK (btrim(object_key) <> ''),
    sha256 bytea,
    mime_type text,
    size_bytes bigint,
    width_px int,
    height_px int,
    dpi_x numeric(8,2),
    dpi_y numeric(8,2),
    has_alpha boolean,
    state text NOT NULL CHECK (state IN ('pending', 'ready', 'rejected', 'retired')),
    verified_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    row_version bigint NOT NULL DEFAULT 1 CHECK (row_version > 0),
    UNIQUE (org_id, id),
    UNIQUE (bucket, object_key),
    CHECK (octet_length(sha256) = 32),
    CHECK (size_bytes > 0),
    CHECK (width_px > 0 AND height_px > 0),
    CHECK (state <> 'ready' OR (
        size_bytes IS NOT NULL AND sha256 IS NOT NULL AND mime_type IS NOT NULL AND verified_at IS NOT NULL
        AND (mime_type NOT LIKE 'image/%' OR (width_px IS NOT NULL AND height_px IS NOT NULL))
    ))
);
COMMENT ON TABLE app.assets IS '私有文件';

-- +goose Down
-- 只允许回退空表，已有业务数据时必须通过前向迁移修复。
LOCK TABLE app.integrations, app.shops, app.device_shops, app.assets IN ACCESS EXCLUSIVE MODE;
-- +goose StatementBegin
DO $$
BEGIN
    IF EXISTS (SELECT FROM app.integrations)
       OR EXISTS (SELECT FROM app.shops)
       OR EXISTS (SELECT FROM app.device_shops)
       OR EXISTS (SELECT FROM app.assets) THEN
        RAISE EXCEPTION '该组业务表已有数据，拒绝删表回滚';
    END IF;
END $$;
-- +goose StatementEnd
DROP TABLE app.assets RESTRICT;
DROP TABLE app.device_shops RESTRICT;
DROP TABLE app.shops RESTRICT;
DROP TABLE app.integrations RESTRICT;

-- +goose Up
-- 组织、账号和设备。

CREATE TABLE app.organizations (
    id uuid PRIMARY KEY,
    code text NOT NULL CHECK (btrim(code) <> ''),
    name text NOT NULL CHECK (btrim(name) <> ''),
    timezone text NOT NULL CHECK (btrim(timezone) <> ''),
    state text NOT NULL CHECK (state IN ('active', 'suspended')),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    row_version bigint NOT NULL DEFAULT 1 CHECK (row_version > 0),
    UNIQUE (code)
);
COMMENT ON TABLE app.organizations IS '组织';

CREATE TABLE app.users (
    id uuid PRIMARY KEY,
    auth_subject text NOT NULL CHECK (btrim(auth_subject) <> ''),
    display_name text NOT NULL CHECK (btrim(display_name) <> ''),
    state text NOT NULL CHECK (state IN ('active', 'disabled')),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    row_version bigint NOT NULL DEFAULT 1 CHECK (row_version > 0),
    UNIQUE (auth_subject)
);
COMMENT ON TABLE app.users IS '用户';

CREATE TABLE app.members (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES app.organizations (id) ON DELETE RESTRICT,
    user_id uuid NOT NULL REFERENCES app.users (id) ON DELETE RESTRICT,
    role text NOT NULL CHECK (role IN ('admin', 'operator', 'viewer')),
    state text NOT NULL CHECK (state IN ('active', 'disabled')),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    row_version bigint NOT NULL DEFAULT 1 CHECK (row_version > 0),
    UNIQUE (org_id, id),
    UNIQUE (org_id, user_id)
);
COMMENT ON TABLE app.members IS '组织成员';

CREATE TABLE app.devices (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES app.organizations (id) ON DELETE RESTRICT,
    device_key text NOT NULL CHECK (btrim(device_key) <> ''),
    label text NOT NULL CHECK (btrim(label) <> ''),
    registered_by uuid NOT NULL,
    client_version text NOT NULL CHECK (btrim(client_version) <> ''),
    capabilities text[] NOT NULL,
    last_seen_at timestamptz,
    state text NOT NULL CHECK (state IN ('active', 'disabled')),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    row_version bigint NOT NULL DEFAULT 1 CHECK (row_version > 0),
    UNIQUE (org_id, id),
    UNIQUE (org_id, device_key),
    FOREIGN KEY (org_id, registered_by) REFERENCES app.members (org_id, id) ON DELETE RESTRICT
);
COMMENT ON TABLE app.devices IS '执行设备';

CREATE TABLE app.sessions (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES app.organizations (id) ON DELETE RESTRICT,
    member_id uuid NOT NULL,
    device_id uuid NOT NULL,
    refresh_digest bytea NOT NULL,
    expires_at timestamptz NOT NULL,
    revoked_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    row_version bigint NOT NULL DEFAULT 1 CHECK (row_version > 0),
    UNIQUE (org_id, id),
    UNIQUE (org_id, refresh_digest),
    FOREIGN KEY (org_id, member_id) REFERENCES app.members (org_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (org_id, device_id) REFERENCES app.devices (org_id, id) ON DELETE RESTRICT,
    CHECK (octet_length(refresh_digest) > 0)
);
COMMENT ON TABLE app.sessions IS '会话';

-- +goose Down
-- 只允许回退空表，已有业务数据时必须通过前向迁移修复。
LOCK TABLE app.organizations, app.users, app.members, app.devices, app.sessions IN ACCESS EXCLUSIVE MODE;
-- +goose StatementBegin
DO $$
BEGIN
    IF EXISTS (SELECT FROM app.organizations)
       OR EXISTS (SELECT FROM app.users)
       OR EXISTS (SELECT FROM app.members)
       OR EXISTS (SELECT FROM app.devices)
       OR EXISTS (SELECT FROM app.sessions) THEN
        RAISE EXCEPTION '该组业务表已有数据，拒绝删表回滚';
    END IF;
END $$;
-- +goose StatementEnd
DROP TABLE app.sessions RESTRICT;
DROP TABLE app.devices RESTRICT;
DROP TABLE app.members RESTRICT;
DROP TABLE app.users RESTRICT;
DROP TABLE app.organizations RESTRICT;

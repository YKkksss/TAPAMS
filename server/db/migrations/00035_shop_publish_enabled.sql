-- +goose Up
-- 工作台自己的店铺发布开关，与妙手授权状态完全分离。
-- 使用旁路表，避免修改由数据库管理员持有的第三方店铺主表。
CREATE TABLE app.shop_preferences (
    org_id uuid NOT NULL REFERENCES app.organizations (id) ON DELETE RESTRICT,
    shop_id uuid NOT NULL,
    publish_enabled boolean NOT NULL DEFAULT true,
    updated_at timestamptz NOT NULL DEFAULT now(),
    row_version bigint NOT NULL DEFAULT 1 CHECK (row_version > 0),
    PRIMARY KEY (org_id, shop_id),
    FOREIGN KEY (org_id, shop_id) REFERENCES app.shops (org_id, id) ON DELETE CASCADE
);
COMMENT ON TABLE app.shop_preferences IS '工作台本地店铺发布偏好，不修改第三方店铺';

ALTER TABLE app.shop_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.shop_preferences FORCE ROW LEVEL SECURITY;
CREATE POLICY org_scope ON app.shop_preferences
    USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
    WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE ON app.shop_preferences TO tapams_api;

-- +goose Down
DROP POLICY IF EXISTS org_scope ON app.shop_preferences;
ALTER TABLE app.shop_preferences DISABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON app.shop_preferences FROM tapams_api;
DROP TABLE app.shop_preferences;

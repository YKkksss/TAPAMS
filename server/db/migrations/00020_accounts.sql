-- +goose Up
-- 登录前只能按完整账号定位凭据；业务数据仍须按服务端归属绑定组织。
CREATE TABLE app.account_credentials (
    username text PRIMARY KEY CHECK (username ~ '^[a-z0-9][a-z0-9_.-]{2,31}$'),
    password_hash bytea NOT NULL CHECK (octet_length(password_hash)=60),
    org_id uuid NOT NULL,
    member_id uuid NOT NULL,
    UNIQUE (org_id, member_id),
    FOREIGN KEY (org_id, member_id) REFERENCES app.members(org_id,id) ON DELETE RESTRICT
);
ALTER TABLE app.account_credentials ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.account_credentials FORCE ROW LEVEL SECURITY;
CREATE POLICY credential_lookup ON app.account_credentials FOR SELECT TO tapams_api
    USING (username=current_setting('app.login_name',true));
CREATE POLICY credential_creation ON app.account_credentials FOR INSERT TO tapams_api
    WITH CHECK (org_id=NULLIF(current_setting('app.org_id',true),'')::uuid);
GRANT SELECT, INSERT ON app.account_credentials TO tapams_api;
GRANT INSERT (id,code,name,timezone,state) ON app.organizations TO tapams_api;
GRANT INSERT (id,auth_subject,display_name,state) ON app.users TO tapams_api;

-- +goose Down
-- 凭据表强制 RLS，不能依赖表所有者的普通 SELECT 判断是否为空。
LOCK TABLE app.account_credentials IN ACCESS EXCLUSIVE MODE;
ALTER TABLE app.account_credentials NO FORCE ROW LEVEL SECURITY;
-- +goose StatementBegin
DO $$
BEGIN
    IF EXISTS (SELECT FROM app.account_credentials) THEN
        RAISE EXCEPTION '已有注册账号，不允许回退';
    END IF;
END $$;
-- +goose StatementEnd
DROP TABLE app.account_credentials RESTRICT;
REVOKE INSERT (id,code,name,timezone,state) ON app.organizations FROM tapams_api;
REVOKE INSERT (id,auth_subject,display_name,state) ON app.users FROM tapams_api;

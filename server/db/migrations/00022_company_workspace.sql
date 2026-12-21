-- +goose Up
-- 一期每个部署只有一个自助注册目标。已有多套数据时禁止猜测归属。
LOCK TABLE app.account_credentials IN ACCESS EXCLUSIVE MODE;
ALTER TABLE app.account_credentials NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.organizations ADD COLUMN company_workspace boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX ux_company_workspace ON app.organizations(company_workspace) WHERE company_workspace;
-- +goose StatementBegin
DO $$
DECLARE
    existing uuid;
BEGIN
    IF (SELECT count(DISTINCT org_id) FROM app.account_credentials)>1 THEN
        RAISE EXCEPTION '已有多个账号空间，请先核对业务数据归属，禁止自动合并';
    END IF;
    SELECT org_id INTO existing FROM app.account_credentials LIMIT 1;
    IF existing IS NULL THEN
        INSERT INTO app.organizations(id,code,name,timezone,state,company_workspace)
        VALUES(gen_random_uuid(),'tapams-company','公司工作空间','Asia/Bangkok','active',true);
    ELSE
        UPDATE app.organizations SET company_workspace=true WHERE id=existing;
    END IF;
END $$;
-- +goose StatementEnd
ALTER TABLE app.account_credentials FORCE ROW LEVEL SECURITY;
ALTER POLICY credential_creation ON app.account_credentials WITH CHECK (
    org_id=NULLIF(current_setting('app.org_id',true),'')::uuid
    AND EXISTS (SELECT 1 FROM app.organizations o WHERE o.id=org_id AND o.company_workspace AND o.state='active')
);
REVOKE INSERT (id,code,name,timezone,state) ON app.organizations FROM tapams_api;

-- 同一安装可切换不同账号，设备租约仍绑定实际登录成员。
ALTER TABLE app.devices DROP CONSTRAINT devices_org_id_device_key_key,
    ADD CONSTRAINT uq_member_device UNIQUE(org_id,registered_by,device_key);

-- +goose Down
LOCK TABLE app.account_credentials IN ACCESS EXCLUSIVE MODE;
ALTER TABLE app.account_credentials NO FORCE ROW LEVEL SECURITY;
-- +goose StatementBegin
DO $$
BEGIN
    IF EXISTS (SELECT org_id FROM app.account_credentials GROUP BY org_id HAVING count(*)>1) THEN
        RAISE EXCEPTION '已有多个共享账号，禁止自动回退';
    END IF;
END $$;
-- +goose StatementEnd
ALTER TABLE app.account_credentials FORCE ROW LEVEL SECURITY;
ALTER TABLE app.devices DROP CONSTRAINT uq_member_device, ADD UNIQUE(org_id,device_key);
GRANT INSERT (id,code,name,timezone,state) ON app.organizations TO tapams_api;
ALTER POLICY credential_creation ON app.account_credentials WITH CHECK (
    org_id=NULLIF(current_setting('app.org_id',true),'')::uuid
);
DELETE FROM app.organizations WHERE company_workspace AND code='tapams-company'
    AND NOT EXISTS (SELECT FROM app.members WHERE org_id=organizations.id);
ALTER TABLE app.organizations DROP COLUMN company_workspace;

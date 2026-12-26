-- +goose Up
-- 组织级采集商品原始数据留存策略。实际清理由定时任务读取本表执行。
CREATE TABLE app.collection_settings (
    org_id uuid PRIMARY KEY REFERENCES app.organizations(id) ON DELETE RESTRICT,
    echotik_retention_days int NOT NULL DEFAULT 30 CHECK (echotik_retention_days BETWEEN 1 AND 3650),
    temu_retention_days int NOT NULL DEFAULT 30 CHECK (temu_retention_days BETWEEN 1 AND 3650),
    updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE app.collection_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.collection_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY org_scope ON app.collection_settings
    USING (org_id=NULLIF(current_setting('app.org_id',true),'')::uuid)
    WITH CHECK (org_id=NULLIF(current_setting('app.org_id',true),'')::uuid);
GRANT SELECT, INSERT, UPDATE ON app.collection_settings TO tapams_api;
GRANT SELECT ON app.collection_settings TO tapams_worker;

-- +goose Down
DROP TABLE app.collection_settings;

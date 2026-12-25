-- +goose Up
-- 采集箱创建记录沿用组织级隔离，并只开放本功能需要的最小权限。
ALTER TABLE app.collect_box_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.collect_box_items FORCE ROW LEVEL SECURITY;

CREATE POLICY org_scope ON app.collect_box_items
    USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
    WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

-- +goose StatementBegin
DO $$
BEGIN
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'tapams_api')
       AND NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'tapams_worker') THEN
        RETURN;
    END IF;

    GRANT SELECT ON app.collect_box_items TO tapams_api, tapams_worker;
    GRANT INSERT ON app.collect_box_items TO tapams_api;
    GRANT UPDATE (state, detail_id, response_snapshot, last_error, request_hash,
                  request_snapshot, updated_at, row_version)
        ON app.collect_box_items TO tapams_api, tapams_worker;
END $$;
-- +goose StatementEnd

-- +goose Down
DROP POLICY IF EXISTS org_scope ON app.collect_box_items;
ALTER TABLE app.collect_box_items DISABLE ROW LEVEL SECURITY;

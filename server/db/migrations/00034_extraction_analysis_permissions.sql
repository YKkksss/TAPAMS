-- +goose Up
ALTER TABLE app.extraction_analyses ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.extraction_analyses FORCE ROW LEVEL SECURITY;
CREATE POLICY org_scope ON app.extraction_analyses
    USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
    WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);
GRANT SELECT, INSERT ON app.extraction_analyses TO tapams_api;
GRANT SELECT ON app.extraction_analyses TO tapams_worker;

-- +goose Down
DROP POLICY IF EXISTS org_scope ON app.extraction_analyses;
ALTER TABLE app.extraction_analyses DISABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON app.extraction_analyses FROM tapams_api, tapams_worker;

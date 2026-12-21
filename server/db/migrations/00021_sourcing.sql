-- +goose Up
ALTER TABLE app.source_items
    ADD COLUMN category text NOT NULL DEFAULT 'garment' CHECK (category IN ('print','garment')),
    ADD COLUMN revision int NOT NULL DEFAULT 1 CHECK (revision > 0);
UPDATE app.source_items SET category='print' WHERE route IN ('direct','generate');
GRANT UPDATE(category,revision,route) ON app.source_items TO tapams_api;
CREATE INDEX ix_source_batch ON app.source_items(org_id,batch_id,captured_at DESC,id DESC);

-- 每次确认固定当时的分类和正背顺序，重复确认不重复产生工作。
CREATE TABLE app.source_intents (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL,
    primary_id uuid NOT NULL,
    secondary_id uuid,
    face_mode text NOT NULL CHECK (face_mode IN ('front','back','pair')),
    route text NOT NULL CHECK (route IN ('direct','extract','generate')),
    copies int NOT NULL,
    created_by uuid NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    CHECK ((face_mode='pair')=(secondary_id IS NOT NULL) AND primary_id<>secondary_id OR
           (face_mode<>'pair' AND secondary_id IS NULL)),
    CHECK ((route='generate' AND copies BETWEEN 5 AND 10) OR (route<>'generate' AND copies=0)),
    FOREIGN KEY (org_id,primary_id) REFERENCES app.source_items(org_id,id),
    FOREIGN KEY (org_id,secondary_id) REFERENCES app.source_items(org_id,id),
    FOREIGN KEY (org_id,created_by) REFERENCES app.members(org_id,id),
    UNIQUE NULLS NOT DISTINCT (org_id,primary_id,secondary_id,face_mode,route,copies)
);
CREATE INDEX ix_source_secondary ON app.source_intents(org_id,secondary_id) WHERE secondary_id IS NOT NULL;
ALTER TABLE app.source_intents ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.source_intents FORCE ROW LEVEL SECURITY;
CREATE POLICY org_scope ON app.source_intents USING (org_id=NULLIF(current_setting('app.org_id',true),'')::uuid);
GRANT SELECT,INSERT ON app.source_intents TO tapams_api;
GRANT SELECT ON app.source_intents TO tapams_worker;

-- +goose Down
-- +goose StatementBegin
DO $$
BEGIN
    IF EXISTS (SELECT FROM app.source_intents) OR EXISTS (SELECT FROM app.source_items WHERE revision>1) THEN
        RAISE EXCEPTION '已有确认或人工修正记录，禁止回退';
    END IF;
END $$;
-- +goose StatementEnd
DROP TABLE app.source_intents;
DROP INDEX app.ix_source_batch;
ALTER TABLE app.source_items DROP COLUMN category, DROP COLUMN revision;
REVOKE UPDATE(route) ON app.source_items FROM tapams_api;

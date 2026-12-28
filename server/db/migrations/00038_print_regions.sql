-- +goose Up
-- 印面是生产快照。可纠正的部位独立存放，审核冻结和编号均不变。
CREATE TABLE app.print_regions (
    org_id uuid NOT NULL,
    face_id uuid NOT NULL,
    part text NOT NULL CHECK (part IN ('前胸大图','左胸小标','右胸小标','前下摆','左前下摆','右前下摆','后背大图','后领小标','左袖','右袖')),
    link_group uuid,
    position jsonb CHECK (position IS NULL OR jsonb_typeof(position)='object'),
    row_version bigint NOT NULL DEFAULT 1,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY(org_id,face_id),
    FOREIGN KEY(org_id,face_id) REFERENCES app.design_faces(org_id,id) ON DELETE CASCADE
);
CREATE INDEX print_regions_group ON app.print_regions(org_id,link_group) WHERE link_group IS NOT NULL;
ALTER TABLE app.print_regions ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.print_regions FORCE ROW LEVEL SECURITY;
CREATE POLICY org_scope ON app.print_regions
    USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
    WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE ON app.print_regions TO tapams_api;
GRANT SELECT, INSERT ON app.print_regions TO tapams_worker;
-- 在组织隔离策略下逐个补齐。历史裂变用批次、源组和序号共同隔离，普通批次不推断关联。
-- +goose StatementBegin
DO $$
DECLARE tenant uuid;
BEGIN
    FOR tenant IN SELECT id FROM app.organizations LOOP
        PERFORM set_config('app.org_id',tenant::text,true);
        INSERT INTO app.print_regions(org_id,face_id,part,link_group)
        SELECT f.org_id,f.id,
            CASE WHEN f.quality->>'part' IN ('前胸大图','左胸小标','右胸小标','前下摆','左前下摆','右前下摆','后背大图','后领小标','左袖','右袖')
              THEN f.quality->>'part' WHEN f.side='back' THEN '后背大图' ELSE '前胸大图' END,
            CASE
              WHEN v.face_mode='pair' OR f.quality ? 'print_parts' OR f.quality ? 'paired_from_version_id' THEN NULL
              WHEN d.origin='extracted' AND coalesce(f.quality->>'pair_group_id',f.quality->>'batch_id') ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
                THEN coalesce(f.quality->>'pair_group_id',f.quality->>'batch_id')::uuid
              WHEN d.origin='extracted' THEN f.reference_image_id
              WHEN d.origin='generated' AND f.quality ?& array['batch_id','pair_group_id','variant_no']
                THEN md5((f.quality->>'batch_id')||':'||(f.quality->>'pair_group_id')||':'||(f.quality->>'variant_no'))::uuid
            END
        FROM app.design_faces f JOIN app.design_versions v ON v.org_id=f.org_id AND v.id=f.design_version_id
        JOIN app.designs d ON d.org_id=v.org_id AND d.id=v.design_id WHERE f.org_id=tenant;
    END LOOP;
END $$;
-- +goose StatementEnd

-- +goose Down
DROP TABLE app.print_regions;

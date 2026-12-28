-- +goose Up
-- 印花中心详情弹窗需要在候选稿阶段修正 AI 识别的正背面；名称更新保持原有权限范围。
-- +goose StatementBegin
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'tapams_api') THEN
        GRANT UPDATE (face_mode) ON app.design_versions TO tapams_api;
        GRANT UPDATE (side) ON app.design_faces TO tapams_api;
    END IF;
END $$;
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'tapams_api') THEN
        REVOKE UPDATE (face_mode) ON app.design_versions FROM tapams_api;
        REVOKE UPDATE (side) ON app.design_faces FROM tapams_api;
    END IF;
END $$;
-- +goose StatementEnd

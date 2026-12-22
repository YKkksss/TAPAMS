-- +goose Up
-- 组织共享的第三方凭据只保存服务端加密密文，前端永远不能读取明文。
ALTER TABLE app.integrations
    ADD COLUMN credential_ciphertext bytea,
    ADD COLUMN credential_fingerprint text;

ALTER TABLE app.integrations
    ADD CONSTRAINT integrations_credential_ciphertext_valid
    CHECK (credential_ciphertext IS NULL OR octet_length(credential_ciphertext) >= 28),
    ADD CONSTRAINT integrations_credential_fingerprint_valid
    CHECK (credential_fingerprint IS NULL OR btrim(credential_fingerprint) <> '');

-- +goose StatementBegin
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'tapams_api') THEN
        GRANT UPDATE (credential_ref, credential_ciphertext, credential_fingerprint, state,
            expires_at, last_checked_at, updated_at, row_version)
            ON app.integrations TO tapams_api;
    END IF;
END $$;
-- +goose StatementEnd

-- +goose Down
ALTER TABLE app.integrations
    DROP CONSTRAINT integrations_credential_fingerprint_valid,
    DROP CONSTRAINT integrations_credential_ciphertext_valid,
    DROP COLUMN credential_fingerprint,
    DROP COLUMN credential_ciphertext;

-- +goose Up
-- P03 幂等领取重试需要轮换租约摘要；仅开放该字段的更新权限。
GRANT UPDATE (lease_digest) ON app.step_attempts TO tapams_api;

-- +goose Down
REVOKE UPDATE (lease_digest) ON app.step_attempts FROM tapams_api;

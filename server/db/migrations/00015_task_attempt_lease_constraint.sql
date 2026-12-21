-- +goose Up
-- 已结束/已过期的本地尝试会清空 lease_until，运行中尝试仍必须保留完整租约。
ALTER TABLE app.step_attempts
    DROP CONSTRAINT step_attempts_check1;

ALTER TABLE app.step_attempts
    ADD CONSTRAINT step_attempts_lease_state_check CHECK (
        operator_id IS NOT NULL
        OR (
            lease_digest IS NOT NULL
            AND (state <> 'running' OR lease_until IS NOT NULL)
        )
    );

-- +goose Down
ALTER TABLE app.step_attempts
    DROP CONSTRAINT step_attempts_lease_state_check;

ALTER TABLE app.step_attempts
    ADD CONSTRAINT step_attempts_check1 CHECK (
        operator_id IS NOT NULL
        OR (lease_digest IS NOT NULL AND lease_until IS NOT NULL)
    );

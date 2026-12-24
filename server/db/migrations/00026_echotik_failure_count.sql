-- +goose Up
-- 记录同行商品连续采集失败次数，用于三次失败后永久跳过。
ALTER TABLE app.echotik_items
    ADD COLUMN failure_count int NOT NULL DEFAULT 0 CHECK (failure_count >= 0);

-- +goose Down
ALTER TABLE app.echotik_items DROP COLUMN failure_count;

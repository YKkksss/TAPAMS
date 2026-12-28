-- +goose Up
ALTER TABLE app.creative_prompts ADD COLUMN title_prompt text
    CHECK (char_length(btrim(title_prompt)) BETWEEN 1 AND 6000);
-- 标题可暂空，保留 NOT NULL，提交时仍按实际发布版本预检。
ALTER TABLE app.products DROP CONSTRAINT products_title_th_check;

-- +goose Down
ALTER TABLE app.products ADD CONSTRAINT products_title_th_check CHECK (btrim(title_th) <> '');
ALTER TABLE app.creative_prompts DROP COLUMN title_prompt;

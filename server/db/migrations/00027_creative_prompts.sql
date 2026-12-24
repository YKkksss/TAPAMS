-- +goose Up
-- 组织共享的 AI 提示词。提示词不是凭据，不保存第三方密钥，但按组织隔离。
CREATE TABLE app.creative_prompts (
    org_id uuid PRIMARY KEY REFERENCES app.organizations(id) ON DELETE RESTRICT,
    cutout_prompt text NOT NULL CHECK (char_length(btrim(cutout_prompt)) BETWEEN 1 AND 6000),
    variation_prompt text NOT NULL CHECK (char_length(btrim(variation_prompt)) BETWEEN 1 AND 6000),
    updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE app.creative_prompts ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.creative_prompts FORCE ROW LEVEL SECURITY;
CREATE POLICY org_scope ON app.creative_prompts
    USING (org_id=NULLIF(current_setting('app.org_id',true),'')::uuid)
    WITH CHECK (org_id=NULLIF(current_setting('app.org_id',true),'')::uuid);
GRANT SELECT, INSERT, UPDATE ON app.creative_prompts TO tapams_api;
GRANT SELECT ON app.creative_prompts TO tapams_worker;

-- +goose Down
DROP TABLE app.creative_prompts;

package db

import (
	"context"

	"github.com/jackc/pgx/v5/pgtype"
)

// CreativePromptSettings 是组织共享的抠图、裂变与泰语标题提示词。
type CreativePromptSettings struct {
	OrgID           pgtype.UUID
	CutoutPrompt    string
	VariationPrompt string
	TitlePrompt     string
	UpdatedAt       pgtype.Timestamptz
}

func (q *Queries) GetCreativePromptSettings(ctx context.Context, orgID pgtype.UUID) (CreativePromptSettings, error) {
	var out CreativePromptSettings
	err := q.db.QueryRow(ctx, `
		SELECT org_id, cutout_prompt, variation_prompt, COALESCE(title_prompt,''), updated_at
		FROM app.creative_prompts WHERE org_id=$1`, orgID).Scan(
		&out.OrgID, &out.CutoutPrompt, &out.VariationPrompt, &out.TitlePrompt, &out.UpdatedAt)
	return out, err
}

func (q *Queries) UpsertCreativePromptSettings(ctx context.Context, orgID pgtype.UUID, cutout, variation, title string) (CreativePromptSettings, error) {
	var out CreativePromptSettings
	err := q.db.QueryRow(ctx, `
		INSERT INTO app.creative_prompts AS current_settings(org_id, cutout_prompt, variation_prompt, title_prompt, updated_at)
		VALUES($1,$2,$3,NULLIF($4,''),clock_timestamp())
		ON CONFLICT (org_id) DO UPDATE SET
			cutout_prompt=EXCLUDED.cutout_prompt,
			variation_prompt=EXCLUDED.variation_prompt,
			title_prompt=COALESCE(EXCLUDED.title_prompt,current_settings.title_prompt),
			updated_at=clock_timestamp()
		RETURNING org_id, cutout_prompt, variation_prompt, COALESCE(title_prompt,''), updated_at`,
		orgID, cutout, variation, title).Scan(
		&out.OrgID, &out.CutoutPrompt, &out.VariationPrompt, &out.TitlePrompt, &out.UpdatedAt)
	return out, err
}

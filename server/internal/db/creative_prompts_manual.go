package db

import (
	"context"

	"github.com/jackc/pgx/v5/pgtype"
)

// CreativePromptSettings 是组织共享的抠图与裂变提示词。
type CreativePromptSettings struct {
	OrgID           pgtype.UUID
	CutoutPrompt    string
	VariationPrompt string
	UpdatedAt       pgtype.Timestamptz
}

func (q *Queries) GetCreativePromptSettings(ctx context.Context, orgID pgtype.UUID) (CreativePromptSettings, error) {
	var out CreativePromptSettings
	err := q.db.QueryRow(ctx, `
		SELECT org_id, cutout_prompt, variation_prompt, updated_at
		FROM app.creative_prompts WHERE org_id=$1`, orgID).Scan(
		&out.OrgID, &out.CutoutPrompt, &out.VariationPrompt, &out.UpdatedAt)
	return out, err
}

func (q *Queries) UpsertCreativePromptSettings(ctx context.Context, orgID pgtype.UUID, cutout, variation string) (CreativePromptSettings, error) {
	var out CreativePromptSettings
	err := q.db.QueryRow(ctx, `
		INSERT INTO app.creative_prompts(org_id, cutout_prompt, variation_prompt, updated_at)
		VALUES($1,$2,$3,clock_timestamp())
		ON CONFLICT (org_id) DO UPDATE SET
			cutout_prompt=EXCLUDED.cutout_prompt,
			variation_prompt=EXCLUDED.variation_prompt,
			updated_at=clock_timestamp()
		RETURNING org_id, cutout_prompt, variation_prompt, updated_at`,
		orgID, cutout, variation).Scan(
		&out.OrgID, &out.CutoutPrompt, &out.VariationPrompt, &out.UpdatedAt)
	return out, err
}

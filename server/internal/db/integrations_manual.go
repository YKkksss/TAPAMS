package db

import (
	"context"

	"github.com/jackc/pgx/v5/pgtype"
)

// IntegrationCredentialRow 是凭据设置接口需要的最小字段集合。
// 该文件故意不修改 sqlc 生成文件；本机没有 sqlc CLI 时由手写适配层承接新增查询。
type IntegrationCredentialRow struct {
	ID                  pgtype.UUID
	Provider            string
	AccountKey          string
	CredentialRef       string
	CredentialCiphertext []byte
	State               string
	UpdatedAt           pgtype.Timestamptz
}

func (q *Queries) ListIntegrationCredentials(ctx context.Context, orgID pgtype.UUID) ([]IntegrationCredentialRow, error) {
	rows, err := q.db.Query(ctx, `
		SELECT id, provider, account_key, credential_ref, credential_ciphertext, state, updated_at
		FROM app.integrations
		WHERE org_id = $1 AND account_key = 'shared'
		ORDER BY provider, id`, orgID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := make([]IntegrationCredentialRow, 0)
	for rows.Next() {
		var row IntegrationCredentialRow
		if err := rows.Scan(&row.ID, &row.Provider, &row.AccountKey, &row.CredentialRef,
			&row.CredentialCiphertext, &row.State, &row.UpdatedAt); err != nil {
			return nil, err
		}
		result = append(result, row)
	}
	return result, rows.Err()
}

func (q *Queries) UpsertIntegrationCredential(ctx context.Context, id, orgID pgtype.UUID, provider, credentialRef string, ciphertext []byte) (IntegrationCredentialRow, error) {
	var row IntegrationCredentialRow
	err := q.db.QueryRow(ctx, `
		INSERT INTO app.integrations (
			id, org_id, provider, account_key, credential_ref, credential_ciphertext, state,
			expires_at, last_checked_at, created_at, updated_at, row_version
		) VALUES ($1, $2, $3, 'shared', $4, $5, 'active', NULL, NULL, clock_timestamp(), clock_timestamp(), 1)
		ON CONFLICT (org_id, provider, account_key) DO UPDATE SET
			credential_ref = EXCLUDED.credential_ref,
			credential_ciphertext = EXCLUDED.credential_ciphertext,
			state = 'active', expires_at = NULL, last_checked_at = NULL,
			updated_at = clock_timestamp(), row_version = app.integrations.row_version + 1
		RETURNING id, provider, account_key, credential_ref, credential_ciphertext, state, updated_at`,
		id, orgID, provider, credentialRef, ciphertext).Scan(
		&row.ID, &row.Provider, &row.AccountKey, &row.CredentialRef,
		&row.CredentialCiphertext, &row.State, &row.UpdatedAt)
	return row, err
}

func (q *Queries) DeleteIntegrationCredential(ctx context.Context, orgID pgtype.UUID, provider string) error {
	_, err := q.db.Exec(ctx, `
		DELETE FROM app.integrations
		WHERE org_id = $1 AND provider = $2 AND account_key = 'shared'`, orgID, provider)
	return err
}


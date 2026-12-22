-- name: ListIntegrationCredentials :many
SELECT id, provider, account_key, credential_ref, credential_ciphertext, state, updated_at
FROM app.integrations
WHERE org_id = $1 AND account_key = 'shared'
ORDER BY provider, id;

-- name: UpsertIntegrationCredential :one
INSERT INTO app.integrations (
    id, org_id, provider, account_key, credential_ref, credential_ciphertext, state,
    expires_at, last_checked_at, created_at, updated_at, row_version
) VALUES (
    $1, $2, $3, 'shared', $4, $5, 'active',
    NULL, NULL, clock_timestamp(), clock_timestamp(), 1
)
ON CONFLICT (org_id, provider, account_key) DO UPDATE SET
    credential_ref = EXCLUDED.credential_ref,
    credential_ciphertext = EXCLUDED.credential_ciphertext,
    state = 'active',
    expires_at = NULL,
    last_checked_at = NULL,
    updated_at = clock_timestamp(),
    row_version = app.integrations.row_version + 1
RETURNING id, provider, account_key, credential_ref, credential_ciphertext, state, updated_at;

-- name: DeleteIntegrationCredential :exec
DELETE FROM app.integrations
WHERE org_id = $1 AND provider = $2 AND account_key = 'shared';

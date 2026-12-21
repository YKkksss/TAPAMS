-- name: BindOrganization :exec
SELECT set_config('app.org_id', sqlc.arg(organization)::text, true);

-- name: LoginMember :one
SELECT m.role, u.display_name
FROM app.members m
JOIN app.users u ON u.id=m.user_id
JOIN app.organizations o ON o.id=m.org_id
WHERE m.org_id=$1 AND m.id=$2 AND o.code=$3
  AND m.state='active' AND u.state='active' AND o.state='active';

-- name: RegisterDevice :one
INSERT INTO app.devices AS d (id, org_id, device_key, label, registered_by, client_version, capabilities, state)
VALUES ($1,$2,$3,$4,$5,$6,'{}','active')
ON CONFLICT (org_id, registered_by, device_key) DO UPDATE
SET label=excluded.label, client_version=excluded.client_version,
    updated_at=now(), row_version=d.row_version+1
WHERE d.state='active' AND d.registered_by=excluded.registered_by
RETURNING id;

-- name: StartSession :one
-- 会话主键即登录码中的随机编号，同一凭据并发兑换只能提交一次。
INSERT INTO app.sessions (id, org_id, member_id, device_id, refresh_digest, expires_at)
VALUES ($1,$2,$3,$4,$5,$6)
ON CONFLICT (id) DO NOTHING RETURNING id;

-- name: ActiveSession :one
SELECT s.member_id, s.device_id, m.role, u.display_name, s.expires_at
FROM app.sessions s
JOIN app.members m ON m.org_id=s.org_id AND m.id=s.member_id
JOIN app.users u ON u.id=m.user_id
JOIN app.organizations o ON o.id=s.org_id
JOIN app.devices d ON d.org_id=s.org_id AND d.id=s.device_id AND d.registered_by=m.id
WHERE s.org_id=$1 AND s.id=$2 AND s.row_version=$3
  AND s.revoked_at IS NULL AND s.expires_at>now()
  AND m.state='active' AND u.state='active' AND o.state='active' AND d.state='active';

-- name: RotateSession :one
UPDATE app.sessions SET refresh_digest=sqlc.arg(new_digest), updated_at=now(), row_version=row_version+1
WHERE org_id=sqlc.arg(org_id) AND id=sqlc.arg(id) AND row_version=sqlc.arg(row_version)
  AND refresh_digest=sqlc.arg(old_digest) AND revoked_at IS NULL AND expires_at>clock_timestamp()
RETURNING row_version;

-- name: RevokeSession :one
UPDATE app.sessions SET revoked_at=now(), updated_at=now(), row_version=row_version+1
WHERE org_id=$1 AND id=$2 AND row_version=$3 AND revoked_at IS NULL
RETURNING id;

-- name: RecordAudit :exec
INSERT INTO app.audit_events (id, org_id, actor_id, device_id, request_id, action, entity_type, entity_id, changes, occurred_at)
VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,now());

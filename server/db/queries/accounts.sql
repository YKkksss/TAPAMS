-- name: CompanyWorkspace :one
SELECT id,code FROM app.organizations WHERE company_workspace AND state='active';

-- name: CreateAccountUser :exec
INSERT INTO app.users(id,auth_subject,display_name,state)
VALUES ($1,$2,$3,'active');

-- name: CreateAccountMember :exec
INSERT INTO app.members(id,org_id,user_id,role,state)
VALUES ($1,$2,$3,'admin','active');

-- name: CreateCredentials :exec
INSERT INTO app.account_credentials(username,password_hash,org_id,member_id)
VALUES ($1,$2,$3,$4);

-- name: BindLoginName :exec
SELECT set_config('app.login_name',sqlc.arg(username)::text,true);

-- name: FindCredentials :one
SELECT c.org_id,c.member_id,c.password_hash,o.code
FROM app.account_credentials c JOIN app.organizations o ON o.id=c.org_id
WHERE c.username=$1;

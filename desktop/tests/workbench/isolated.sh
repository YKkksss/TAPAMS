#!/usr/bin/env bash
# 仅在笔记本服务器运行。每次分配独立网络与内存卷，不修改共享栈。
set -euo pipefail
cd /home/yks/workspace/projects/tapams
run=$1
[[ "$run" =~ ^p04-[0-9a-f]{12}$ ]]
label="tapams.p04=$run"
sql() { docker exec -i "$run-db" psql -X -qAt -v ON_ERROR_STOP=1 -U postgres -d tapams; }
batch=10000000-0000-4000-8000-000000000003
if [[ "$2" == clean ]]; then
  for name in web worker api minio redis db; do
    if [[ $(docker inspect -f '{{index .Config.Labels "tapams.p04"}}' "$run-$name" 2>/dev/null || true) == "$run" ]]; then
      docker rm -fv "$run-$name" >/dev/null
    fi
  done
  if [[ $(docker network inspect -f '{{index .Labels "tapams.p04"}}' "$run" 2>/dev/null || true) == "$run" ]]; then
    docker network rm "$run" >/dev/null
  fi
  [[ -z $(docker ps -aq --filter "label=$label") && -z $(docker network ls -q --filter "label=$label") ]]
  exit
fi
if [[ "$2" != start ]]; then
  [[ $(docker inspect -f '{{index .Config.Labels "tapams.p04"}}' "$run-db") == "$run" ]]
  read -r org member < <(sql <<< "SELECT org_id||' '||member_id FROM app.account_credentials WHERE username='p04test'")
  case "$2" in
    asset)
      sql <<< "SELECT id FROM app.assets WHERE org_id='$org' AND state='ready' LIMIT 1"
      ;;
    task)
      sql <<SQL
BEGIN;
INSERT INTO app.batches(id,org_id,kind,request_key,request_hash,created_by,selection,state)
VALUES ('$batch','$org','extract','sample',decode(repeat('00',32),'hex'),'$member','{}','created');
INSERT INTO app.steps(id,org_id,batch_id,step_key,kind,executor,required_capability,state,input)
SELECT gen_random_uuid(),'$org','$batch','probe','extract','local','extract','queued',jsonb_build_object('asset_ids',jsonb_build_array(id))
FROM app.assets WHERE org_id='$org' AND state='ready' LIMIT 1;
COMMIT;
SQL
      ;;
    missed)
      sql <<SQL
INSERT INTO app.batches(id,org_id,kind,request_key,request_hash,created_by,selection,state)
VALUES (gen_random_uuid(),'$org','upload','offline-sample',decode(repeat('01',32),'hex'),'$member','{}','created');
SQL
      ;;
    check)
      sql <<SQL
SELECT (SELECT count(*) FROM app.devices),(SELECT count(*) FROM app.assets WHERE state='ready'),
(SELECT count(*) FROM app.step_attempts),(SELECT count(*) FROM app.steps WHERE state='succeeded'),
(SELECT count(*) FROM app.outbox_events WHERE consumed_at IS NOT NULL);
SQL
      ;;
    *) exit 2;;
  esac
  exit
fi

build=$3
[[ "$build" =~ ^tapams-[a-z0-9-]+:[a-z0-9-]+$ ]]
image() {
  if [[ "$1" == api || "$1" == worker ]]; then
    docker image inspect -f '{{.Id}}' "$build"
  else
    docker inspect -f '{{.Image}}' "tapams-stack-$1-1"
  fi
}
docker network create --label "$label" "$run" >/dev/null
launch() {
  local name=$1
  shift
  docker run -d --name "$run-$name" --network "$run" --network-alias "$name" --label "$label" "$@" >/dev/null
}
export POSTGRES_PASSWORD=$(openssl rand -hex 24)
export MIGRATE_DB_PASSWORD=$(openssl rand -hex 24)
export API_DB_PASSWORD=$(openssl rand -hex 24)
export WORKER_DB_PASSWORD=$(openssl rand -hex 24)
export MINIO_ROOT_PASSWORD=$(openssl rand -hex 24)
export TAPAMS_AUTH_KEY=$(openssl rand -hex 32)
launch db -e POSTGRES_DB=tapams -e POSTGRES_PASSWORD -e MIGRATE_DB_PASSWORD -e API_DB_PASSWORD -e WORKER_DB_PASSWORD \
  --tmpfs /var/lib/postgresql/data -v "$PWD/docker/postgres/01-roles.sql:/docker-entrypoint-initdb.d/01-roles.sql:ro" "$(image postgres)"
launch redis --tmpfs /data "$(image redis)"
launch minio -e MINIO_ROOT_USER=p04-user -e MINIO_ROOT_PASSWORD -e MINIO_BROWSER=off --tmpfs /data:uid=65532,gid=65532 -p 127.0.0.1::9000 "$(image minio)" server /data
for i in {1..30}; do
  if docker exec "$run-db" pg_isready -h 127.0.0.1 -U postgres -d tapams >/dev/null; then break; fi
  sleep 1
done
export DATABASE_URL="postgres://tapams_migrate:$MIGRATE_DB_PASSWORD@db:5432/tapams?sslmode=disable"
if [[ "${4:-}" == upgrade ]]; then
  docker run --rm --network "$run" -e DATABASE_URL "$(docker inspect -f '{{.Image}}' tapams-stack-api-1)" /bin/migrate
fi
docker run --rm --network "$run" -e DATABASE_URL "$(image api)" /bin/migrate
port() { docker port "$run-$1" "$2" | cut -d: -f2; }
export OBJECT_STORAGE_SECRET_KEY=$MINIO_ROOT_PASSWORD
common=(-e DATABASE_URL -e REDIS_URL=redis://redis:6379/0 -e OBJECT_STORAGE_ENDPOINT=http://minio:9000
  -e OBJECT_STORAGE_PUBLIC_ENDPOINT=http://127.0.0.1:29141 -e OBJECT_STORAGE_REGION=us-east-1
  -e OBJECT_STORAGE_BUCKET="$run" -e OBJECT_STORAGE_ACCESS_KEY=p04-user -e OBJECT_STORAGE_SECRET_KEY
  -e OBJECT_STORAGE_FORCE_PATH_STYLE=true -e OBJECT_STORAGE_AUTO_CREATE_BUCKET=true)
export DATABASE_URL="postgres://tapams_api:$API_DB_PASSWORD@db:5432/tapams?sslmode=disable"
launch api "${common[@]}" -e HTTP_ADDR=:8080 -e TAPAMS_AUTH_KEY "$(image api)" /bin/api
export DATABASE_URL="postgres://tapams_worker:$WORKER_DB_PASSWORD@db:5432/tapams?sslmode=disable"
launch worker "${common[@]}" "$(image worker)" /bin/worker
launch web -p 127.0.0.1::8080 -v "$PWD/docker/nginx/nginx.conf:/etc/nginx/nginx.conf:ro" "$(image nginx)"
for i in {1..20}; do
  if docker exec "$run-web" wget -q -O /dev/null http://127.0.0.1:8080/readyz; then break; fi
  sleep 1
done
docker exec "$run-web" wget -q -O /dev/null http://127.0.0.1:8080/readyz
echo "$(port web 8080) $(port minio 9000)"

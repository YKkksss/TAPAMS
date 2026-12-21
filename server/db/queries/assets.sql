-- name: CreateAsset :one
INSERT INTO app.assets (id, org_id, kind, bucket, object_key, sha256, mime_type, size_bytes, state)
VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'pending')
RETURNING id, kind, state;

-- name: GetAsset :one
SELECT id, kind, state, mime_type, sha256, size_bytes, width_px, height_px,
       dpi_x, dpi_y, has_alpha, row_version
FROM app.assets
WHERE org_id=$1 AND id=$2;

-- name: GetAssetObject :one
SELECT id, kind, bucket, object_key, state, mime_type, sha256, size_bytes,
       width_px, height_px, dpi_x, dpi_y, has_alpha, row_version
FROM app.assets
WHERE org_id=$1 AND id=$2
FOR UPDATE;

-- name: CompleteAsset :one
UPDATE app.assets
SET state='ready', mime_type=$3, sha256=$4, size_bytes=$5, width_px=$6,
    height_px=$7, dpi_x=$8, dpi_y=$9, has_alpha=$10, verified_at=clock_timestamp(),
    updated_at=clock_timestamp(), row_version=row_version+1
WHERE org_id=$1 AND id=$2 AND state='pending' AND row_version=$11
RETURNING id, kind, state, mime_type, sha256, size_bytes, width_px, height_px,
          dpi_x, dpi_y, has_alpha, row_version;

-- name: RejectAsset :exec
UPDATE app.assets
SET state='rejected', updated_at=clock_timestamp(), row_version=row_version+1
WHERE org_id=$1 AND id=$2 AND state='pending';

-- name: DeletePendingAsset :exec
DELETE FROM app.assets
WHERE org_id=$1 AND id=$2 AND state='pending';

-- name: ReserveAssetRequest :one
INSERT INTO app.asset_requests (id, org_id, operation, request_key, request_hash, asset_id)
VALUES ($1,$2,$3,$4,$5,$6)
ON CONFLICT (org_id, operation, request_key) DO NOTHING
RETURNING asset_id;

-- name: GetAssetRequest :one
SELECT request_hash, asset_id
FROM app.asset_requests
WHERE org_id=$1 AND operation=$2 AND request_key=$3;

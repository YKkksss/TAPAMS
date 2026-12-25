-- name: CreateDesign :one
INSERT INTO app.designs (id, org_id, source_id, origin, label)
VALUES ($1,$2,$3,$4,$5)
RETURNING id, org_id, source_id, origin, label, created_at, updated_at, row_version;

-- name: CreateDesignVersion :one
INSERT INTO app.design_versions (id, org_id, design_id, version_no, face_mode, state, created_by)
VALUES ($1,$2,$3,$4,$5,'draft',$6)
RETURNING id, org_id, design_id, version_no, face_mode, state, created_by, created_at, updated_at, row_version;

-- name: FindSourceImageID :one
SELECT id
FROM app.source_images
WHERE org_id=$1 AND source_id=$2 AND asset_id=$3 AND sort_no=0;

-- name: FindPrimarySourceImageID :one
SELECT id
FROM app.source_images
WHERE org_id=$1 AND source_id=$2 AND sort_no=0;

-- name: GetSourceCategory :one
SELECT category
FROM app.source_items
WHERE org_id=$1 AND id=$2 AND channel='upload';

-- name: CreateDesignFace :one
INSERT INTO app.design_faces (id, org_id, design_version_id, side, art_asset_id, reference_image_id, placement, quality)
VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
RETURNING id, org_id, design_version_id, side, art_asset_id, reference_image_id, placement, quality, created_at, updated_at, row_version;

-- name: ListDesigns :many
SELECT d.id AS design_id, d.source_id, d.origin, d.label, d.created_at AS design_created_at,
       v.id AS version_id, v.version_no, v.face_mode, v.state, v.created_at AS version_created_at,
       f.id AS face_id, f.side, f.art_asset_id, f.reference_image_id, si.source_id AS face_source_id, f.placement, f.quality,
       a.sha256 AS art_sha256, a.size_bytes AS art_size_bytes, a.mime_type AS art_mime_type
FROM app.designs d
JOIN app.design_versions v ON v.org_id=d.org_id AND v.design_id=d.id
JOIN app.design_faces f ON f.org_id=v.org_id AND f.design_version_id=v.id
LEFT JOIN app.source_images si ON si.org_id=f.org_id AND si.id=f.reference_image_id
JOIN app.assets a ON a.org_id=f.org_id AND a.id=f.art_asset_id
WHERE d.org_id=$1
  AND v.state <> 'retired'
  AND ($2::text='' OR v.state=$2)
ORDER BY d.created_at DESC, v.version_no DESC, f.side ASC;

-- name: ReviewDesign :one
UPDATE app.design_versions
SET state=$3, updated_at=clock_timestamp(), row_version=row_version+1,
    frozen_at=CASE WHEN $3='approved' THEN clock_timestamp() ELSE frozen_at END
WHERE org_id=$1 AND id=$2 AND state IN ('draft','in_review','approved','rejected')
RETURNING id, state, row_version;

-- name: RetireDesignVersion :one
UPDATE app.design_versions
SET state='retired', updated_at=clock_timestamp(), row_version=row_version+1
WHERE org_id=$1 AND id=$2 AND state <> 'retired'
RETURNING id, state, row_version;

-- name: GetDesignSources :many
SELECT DISTINCT d.source_id, f.side, si.source_id AS face_source_id
FROM app.designs d
JOIN app.design_versions v ON v.org_id=d.org_id AND v.design_id=d.id
JOIN app.design_faces f ON f.org_id=v.org_id AND f.design_version_id=v.id
LEFT JOIN app.source_images si ON si.org_id=f.org_id AND si.id=f.reference_image_id
WHERE d.org_id=$1 AND d.id=$2;

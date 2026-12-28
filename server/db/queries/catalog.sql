-- name: ListStyles :many
SELECT s.id, s.style_code, s.name, s.archived_at, s.created_at, s.updated_at, s.row_version,
       v.id AS style_version_id, v.version_no, v.platform, v.site, v.category_id,
       v.price, v.currency, v.weight_g, v.logistics, v.attributes, v.schema_version,
       v.frozen_at, v.row_version AS version_row_version,
       COUNT(va.id)::int AS variant_count
FROM app.styles s
LEFT JOIN LATERAL (
    SELECT sv.*
    FROM app.style_versions sv
    WHERE sv.org_id = s.org_id AND sv.style_id = s.id
    ORDER BY sv.version_no DESC
    LIMIT 1
) v ON true
LEFT JOIN app.variants va ON va.org_id = s.org_id AND va.style_id = s.id AND va.archived_at IS NULL
WHERE s.org_id = sqlc.arg(org_id)
  AND (sqlc.arg(include_archived)::bool OR s.archived_at IS NULL)
  AND (sqlc.arg(keyword)::text = '' OR s.style_code ILIKE '%' || sqlc.arg(keyword)::text || '%' OR s.name ILIKE '%' || sqlc.arg(keyword)::text || '%')
GROUP BY s.id, s.style_code, s.name, s.archived_at, s.created_at, s.updated_at, s.row_version,
         v.id, v.version_no, v.platform, v.site, v.category_id, v.price, v.currency,
         v.weight_g, v.logistics, v.attributes, v.schema_version, v.frozen_at, v.row_version
ORDER BY s.updated_at DESC, s.id DESC
LIMIT sqlc.arg(page_size);

-- name: GetStyle :one
SELECT id, style_code, name, archived_at, created_at, updated_at, row_version
FROM app.styles
WHERE org_id = sqlc.arg(org_id) AND id = sqlc.arg(id);

-- name: GetStyleVersion :one
SELECT id, org_id, style_id, version_no, platform, site, category_id, price, currency,
       weight_g, logistics, attributes, schema_version, frozen_at, created_at, updated_at, row_version
FROM app.style_versions
WHERE org_id = sqlc.arg(org_id) AND id = sqlc.arg(id);

-- name: GetLatestStyleVersion :one
SELECT id, org_id, style_id, version_no, platform, site, category_id, price, currency,
       weight_g, logistics, attributes, schema_version, frozen_at, created_at, updated_at, row_version
FROM app.style_versions
WHERE org_id = sqlc.arg(org_id) AND style_id = sqlc.arg(style_id)
ORDER BY version_no DESC
LIMIT 1;

-- name: ListVariants :many
SELECT id, org_id, style_id, color_code, color_label, size_code, size_label,
       garment_code, archived_at, created_at, updated_at, row_version
FROM app.variants
WHERE org_id = sqlc.arg(org_id) AND style_id = sqlc.arg(style_id)
  AND (sqlc.arg(include_archived)::bool OR archived_at IS NULL)
ORDER BY color_code, size_code, id;

-- name: CreateStyle :one
INSERT INTO app.styles(id, org_id, style_code, name)
VALUES (sqlc.arg(id), sqlc.arg(org_id), sqlc.arg(style_code), sqlc.arg(name))
RETURNING id, style_code, name, archived_at, created_at, updated_at, row_version;

-- name: CreateStyleVersion :one
INSERT INTO app.style_versions(id, org_id, style_id, version_no, platform, site, category_id,
                               price, currency, weight_g, logistics, attributes, schema_version)
VALUES (sqlc.arg(id), sqlc.arg(org_id), sqlc.arg(style_id), sqlc.arg(version_no), sqlc.arg(platform),
        sqlc.arg(site), sqlc.arg(category_id), sqlc.arg(price), sqlc.arg(currency), sqlc.arg(weight_g),
        sqlc.arg(logistics), sqlc.arg(attributes), sqlc.arg(schema_version))
RETURNING id, org_id, style_id, version_no, platform, site, category_id, price, currency,
          weight_g, logistics, attributes, schema_version, frozen_at, created_at, updated_at, row_version;

-- name: CreateVariant :one
INSERT INTO app.variants(id, org_id, style_id, color_code, color_label, size_code, size_label, garment_code)
VALUES (sqlc.arg(id), sqlc.arg(org_id), sqlc.arg(style_id), sqlc.arg(color_code), sqlc.arg(color_label),
        sqlc.arg(size_code), sqlc.arg(size_label), sqlc.arg(garment_code))
RETURNING id, org_id, style_id, color_code, color_label, size_code, size_label,
          garment_code, archived_at, created_at, updated_at, row_version;

-- name: ArchiveStyle :execrows
UPDATE app.styles
SET archived_at = clock_timestamp(), updated_at = clock_timestamp(), row_version = row_version + 1
WHERE org_id = sqlc.arg(org_id) AND id = sqlc.arg(id) AND archived_at IS NULL;

-- name: ListTemplateSets :many
SELECT id, org_id, style_id, set_key, name, archived_at, created_at, updated_at, row_version
FROM app.template_sets
WHERE org_id = sqlc.arg(org_id) AND style_id = sqlc.arg(style_id)
  AND (sqlc.arg(include_archived)::bool OR archived_at IS NULL)
ORDER BY updated_at DESC, id DESC;

-- name: GetTemplateSet :one
SELECT id, org_id, style_id, set_key, name, archived_at, created_at, updated_at, row_version
FROM app.template_sets
WHERE org_id = sqlc.arg(org_id) AND id = sqlc.arg(id);

-- name: GetLatestTemplateVersion :one
SELECT id, org_id, set_id, version_no, layout_schema, frozen_at, created_at, updated_at, row_version
FROM app.template_versions
WHERE org_id = sqlc.arg(org_id) AND set_id = sqlc.arg(set_id)
ORDER BY version_no DESC
LIMIT 1;

-- name: ListTemplateSlots :many
SELECT s.id, s.org_id, s.template_version_id, split_part(s.slot_key,'@',1)::text AS slot_key, s.kind, s.color_code, s.sort_no,
       s.base_asset_id, s.regions, s.created_at, s.updated_at, s.row_version,
       jsonb_build_object('id',a.id,'kind',a.kind,'state',a.state,'sha256',encode(a.sha256,'hex'),
          'size_bytes',a.size_bytes,'mime_type',a.mime_type,'width_px',a.width_px,'height_px',a.height_px) AS base_asset
FROM app.template_slots s JOIN app.assets a ON a.org_id=s.org_id AND a.id=s.base_asset_id
WHERE s.org_id = sqlc.arg(org_id) AND s.template_version_id = sqlc.arg(template_version_id) AND s.sort_no >= 0
ORDER BY s.sort_no, s.id;

-- name: CreateTemplateSet :one
INSERT INTO app.template_sets(id, org_id, style_id, set_key, name)
VALUES (sqlc.arg(id), sqlc.arg(org_id), sqlc.arg(style_id), sqlc.arg(set_key), sqlc.arg(name))
RETURNING id, org_id, style_id, set_key, name, archived_at, created_at, updated_at, row_version;

-- name: CreateTemplateVersion :one
INSERT INTO app.template_versions(id, org_id, set_id, version_no, layout_schema)
VALUES (sqlc.arg(id), sqlc.arg(org_id), sqlc.arg(set_id), sqlc.arg(version_no), sqlc.arg(layout_schema))
RETURNING id, org_id, set_id, version_no, layout_schema, frozen_at, created_at, updated_at, row_version;

-- name: CreateTemplateSlot :one
INSERT INTO app.template_slots(id, org_id, template_version_id, slot_key, kind, color_code,
                               sort_no, base_asset_id, regions)
VALUES (sqlc.arg(id), sqlc.arg(org_id), sqlc.arg(template_version_id), sqlc.arg(slot_key), sqlc.arg(kind),
        sqlc.narg(color_code), sqlc.arg(sort_no), sqlc.arg(base_asset_id), sqlc.arg(regions))
RETURNING id, org_id, template_version_id, slot_key, kind, color_code, sort_no,
          base_asset_id, regions, created_at, updated_at, row_version;

-- name: ArchiveTemplateSet :execrows
UPDATE app.template_sets
SET archived_at = clock_timestamp(), updated_at = clock_timestamp(), row_version = row_version + 1
WHERE org_id = sqlc.arg(org_id) AND id = sqlc.arg(id) AND archived_at IS NULL;

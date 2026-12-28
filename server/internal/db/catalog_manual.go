package db

// 本文件是 P06 商品与模板查询的轻量手写适配层。项目当前未在开发机安装 sqlc，
// 因此先保持与现有 Queries/事务/RLS 结构一致，后续可由 sqlc 生成物替换。

import (
	"context"
	"encoding/json"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
)

type CatalogListStylesParams struct {
	OrgID           pgtype.UUID
	IncludeArchived bool
	Keyword         string
	PageSize        int32
}

func (q *Queries) CatalogListStyles(ctx context.Context, p CatalogListStylesParams) ([]AppStyle, error) {
	rows, err := q.db.Query(ctx, `SELECT s.id,s.org_id,s.style_code,s.name,s.archived_at,s.created_at,s.updated_at,s.row_version
		FROM app.styles s WHERE s.org_id=$1 AND ($2 OR s.archived_at IS NULL)
		AND ($3='' OR s.style_code ILIKE '%'||$3||'%' OR s.name ILIKE '%'||$3||'%')
		ORDER BY s.updated_at DESC,s.id DESC LIMIT $4`, p.OrgID, p.IncludeArchived, p.Keyword, p.PageSize)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := make([]AppStyle, 0)
	for rows.Next() {
		var v AppStyle
		if err := rows.Scan(&v.ID, &v.OrgID, &v.StyleCode, &v.Name, &v.ArchivedAt, &v.CreatedAt, &v.UpdatedAt, &v.RowVersion); err != nil {
			return nil, err
		}
		result = append(result, v)
	}
	return result, rows.Err()
}

func (q *Queries) CatalogGetStyle(ctx context.Context, org, id pgtype.UUID) (AppStyle, error) {
	var v AppStyle
	err := q.db.QueryRow(ctx, `SELECT id,org_id,style_code,name,archived_at,created_at,updated_at,row_version FROM app.styles WHERE org_id=$1 AND id=$2`, org, id).Scan(&v.ID, &v.OrgID, &v.StyleCode, &v.Name, &v.ArchivedAt, &v.CreatedAt, &v.UpdatedAt, &v.RowVersion)
	return v, err
}

func (q *Queries) CatalogStyleCodeExists(ctx context.Context, org pgtype.UUID, code string) (bool, error) {
	var exists bool
	err := q.db.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM app.styles WHERE org_id=$1 AND style_code=$2)`, org, code).Scan(&exists)
	return exists, err
}

func (q *Queries) CatalogGetLatestStyleVersion(ctx context.Context, org, styleID pgtype.UUID) (AppStyleVersion, error) {
	var v AppStyleVersion
	err := q.db.QueryRow(ctx, `SELECT id,org_id,style_id,version_no,platform,site,category_id,price,currency,weight_g,logistics,attributes,schema_version,frozen_at,created_at,updated_at,row_version FROM app.style_versions WHERE org_id=$1 AND style_id=$2 ORDER BY version_no DESC LIMIT 1`, org, styleID).Scan(&v.ID, &v.OrgID, &v.StyleID, &v.VersionNo, &v.Platform, &v.Site, &v.CategoryID, &v.Price, &v.Currency, &v.WeightG, &v.Logistics, &v.Attributes, &v.SchemaVersion, &v.FrozenAt, &v.CreatedAt, &v.UpdatedAt, &v.RowVersion)
	return v, err
}

func (q *Queries) CatalogListVariants(ctx context.Context, org, styleID pgtype.UUID, includeArchived bool) ([]AppVariant, error) {
	rows, err := q.db.Query(ctx, `SELECT id,org_id,style_id,color_code,color_label,size_code,size_label,garment_code,archived_at,created_at,updated_at,row_version FROM app.variants WHERE org_id=$1 AND style_id=$2 AND ($3 OR archived_at IS NULL) ORDER BY color_code,size_code,id`, org, styleID, includeArchived)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := make([]AppVariant, 0)
	for rows.Next() {
		var v AppVariant
		if err := rows.Scan(&v.ID, &v.OrgID, &v.StyleID, &v.ColorCode, &v.ColorLabel, &v.SizeCode, &v.SizeLabel, &v.GarmentCode, &v.ArchivedAt, &v.CreatedAt, &v.UpdatedAt, &v.RowVersion); err != nil {
			return nil, err
		}
		result = append(result, v)
	}
	return result, rows.Err()
}

func (q *Queries) CatalogCreateStyle(ctx context.Context, v AppStyle) (AppStyle, error) {
	var out AppStyle
	err := q.db.QueryRow(ctx, `INSERT INTO app.styles(id,org_id,style_code,name) VALUES($1,$2,$3,$4) RETURNING id,org_id,style_code,name,archived_at,created_at,updated_at,row_version`, v.ID, v.OrgID, v.StyleCode, v.Name).Scan(&out.ID, &out.OrgID, &out.StyleCode, &out.Name, &out.ArchivedAt, &out.CreatedAt, &out.UpdatedAt, &out.RowVersion)
	return out, err
}
func (q *Queries) CatalogCreateStyleVersion(ctx context.Context, v AppStyleVersion) (AppStyleVersion, error) {
	var out AppStyleVersion
	err := q.db.QueryRow(ctx, `INSERT INTO app.style_versions(id,org_id,style_id,version_no,platform,site,category_id,price,currency,weight_g,logistics,attributes,schema_version) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id,org_id,style_id,version_no,platform,site,category_id,price,currency,weight_g,logistics,attributes,schema_version,frozen_at,created_at,updated_at,row_version`, v.ID, v.OrgID, v.StyleID, v.VersionNo, v.Platform, v.Site, v.CategoryID, v.Price, v.Currency, v.WeightG, v.Logistics, v.Attributes, v.SchemaVersion).Scan(&out.ID, &out.OrgID, &out.StyleID, &out.VersionNo, &out.Platform, &out.Site, &out.CategoryID, &out.Price, &out.Currency, &out.WeightG, &out.Logistics, &out.Attributes, &out.SchemaVersion, &out.FrozenAt, &out.CreatedAt, &out.UpdatedAt, &out.RowVersion)
	return out, err
}
func (q *Queries) CatalogCreateVariant(ctx context.Context, v AppVariant) (AppVariant, error) {
	var out AppVariant
	err := q.db.QueryRow(ctx, `INSERT INTO app.variants(id,org_id,style_id,color_code,color_label,size_code,size_label,garment_code) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id,org_id,style_id,color_code,color_label,size_code,size_label,garment_code,archived_at,created_at,updated_at,row_version`, v.ID, v.OrgID, v.StyleID, v.ColorCode, v.ColorLabel, v.SizeCode, v.SizeLabel, v.GarmentCode).Scan(&out.ID, &out.OrgID, &out.StyleID, &out.ColorCode, &out.ColorLabel, &out.SizeCode, &out.SizeLabel, &out.GarmentCode, &out.ArchivedAt, &out.CreatedAt, &out.UpdatedAt, &out.RowVersion)
	return out, err
}
func (q *Queries) CatalogArchiveStyle(ctx context.Context, org, id pgtype.UUID) error {
	_, err := q.db.Exec(ctx, `UPDATE app.styles SET archived_at=clock_timestamp(),updated_at=clock_timestamp(),row_version=row_version+1 WHERE org_id=$1 AND id=$2 AND archived_at IS NULL`, org, id)
	return err
}
func (q *Queries) CatalogUpdateStyle(ctx context.Context, org, id pgtype.UUID, name string) error {
	_, err := q.db.Exec(ctx, `UPDATE app.styles SET name=$3,updated_at=clock_timestamp(),row_version=row_version+1 WHERE org_id=$1 AND id=$2 AND archived_at IS NULL`, org, id, name)
	return err
}

// CatalogUpdateStyleMaterials 只更新款式最新版本中的商品素材登记与可选的可印区域方案，不触碰其他商品字段。
// 当 schemes 为 nil 时保持原有 print_region_schemes 不变，兼容仅更新素材列表的旧请求。
func (q *Queries) CatalogUpdateStyleMaterials(ctx context.Context, org, styleID, versionID pgtype.UUID, materials, schemes []byte) (bool, error) {
	if schemes == nil {
		result, err := q.db.Exec(ctx, `
			UPDATE app.style_versions
			SET attributes=jsonb_set(coalesce(attributes, '{}'::jsonb), '{product_materials}', $4::jsonb, true),
				updated_at=clock_timestamp(), row_version=row_version+1
			WHERE org_id=$1 AND style_id=$2 AND id=$3 AND frozen_at IS NULL`, org, styleID, versionID, materials)
		if err != nil {
			return false, err
		}
		return result.RowsAffected() == 1, nil
	}
	result, err := q.db.Exec(ctx, `
		UPDATE app.style_versions
		SET attributes=jsonb_set(
				jsonb_set(coalesce(attributes, '{}'::jsonb), '{product_materials}', $4::jsonb, true),
				'{print_region_schemes}', $5::jsonb, true
			),
			updated_at=clock_timestamp(), row_version=row_version+1
		WHERE org_id=$1 AND style_id=$2 AND id=$3 AND frozen_at IS NULL`, org, styleID, versionID, materials, schemes)
	if err != nil {
		return false, err
	}
	return result.RowsAffected() == 1, nil
}

// 同一款式的素材登记和整款保存串行核对最新版本，避免并发覆盖。
func (q *Queries) CatalogLockStyle(ctx context.Context, org, id pgtype.UUID) (AppStyle, error) {
	var v AppStyle
	err := q.db.QueryRow(ctx, `SELECT id,org_id,style_code,name,archived_at,created_at,updated_at,row_version
		FROM app.styles WHERE org_id=$1 AND id=$2 FOR UPDATE`, org, id).
		Scan(&v.ID, &v.OrgID, &v.StyleCode, &v.Name, &v.ArchivedAt, &v.CreatedAt, &v.UpdatedAt, &v.RowVersion)
	return v, err
}

// 停用后服装编码仍然唯一；恢复原行才能保留历史生产 SKU 对规格 ID 的引用。
func (q *Queries) CatalogSyncVariants(ctx context.Context, style AppStyle, variants []AppVariant) error {
	colors, colorLabels := make([]string, len(variants)), make([]string, len(variants))
	sizes, sizeLabels := make([]string, len(variants)), make([]string, len(variants))
	for i, v := range variants {
		colors[i], colorLabels[i] = v.ColorCode, v.ColorLabel
		sizes[i], sizeLabels[i] = v.SizeCode, v.SizeLabel
	}
	_, err := q.db.Exec(ctx, `
		WITH incoming AS (
			SELECT * FROM unnest($4::text[], $5::text[], $6::text[], $7::text[])
				AS r(color_code, color_label, size_code, size_label)
		), retired AS (
			UPDATE app.variants v SET archived_at=now(), updated_at=now(), row_version=row_version+1
			WHERE v.org_id=$1 AND v.style_id=$2 AND v.archived_at IS NULL
			  AND NOT EXISTS (SELECT FROM incoming i WHERE i.color_code=v.color_code AND i.size_code=v.size_code)
		)
		INSERT INTO app.variants AS v(id,org_id,style_id,color_code,color_label,size_code,size_label,garment_code)
		SELECT gen_random_uuid(),$1,$2,color_code,color_label,size_code,size_label,$3::text||'+'||color_code||'+'||size_code
		FROM incoming
		ON CONFLICT (org_id,style_id,color_code,size_code) DO UPDATE
		SET color_label=excluded.color_label, size_label=excluded.size_label,
		    archived_at=NULL, updated_at=now(), row_version=v.row_version+1
		WHERE v.archived_at IS NOT NULL OR v.color_label<>excluded.color_label OR v.size_label<>excluded.size_label`,
		style.OrgID, style.ID, style.StyleCode, colors, colorLabels, sizes, sizeLabels)
	return err
}

func (q *Queries) CatalogListTemplateSets(ctx context.Context, org, styleID pgtype.UUID, includeArchived bool) ([]AppTemplateSet, error) {
	rows, err := q.db.Query(ctx, `SELECT id,org_id,style_id,set_key,name,archived_at,created_at,updated_at,row_version FROM app.template_sets WHERE org_id=$1 AND style_id=$2 AND ($3 OR archived_at IS NULL) ORDER BY updated_at DESC,id DESC`, org, styleID, includeArchived)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := make([]AppTemplateSet, 0)
	for rows.Next() {
		var v AppTemplateSet
		if err := rows.Scan(&v.ID, &v.OrgID, &v.StyleID, &v.SetKey, &v.Name, &v.ArchivedAt, &v.CreatedAt, &v.UpdatedAt, &v.RowVersion); err != nil {
			return nil, err
		}
		result = append(result, v)
	}
	return result, rows.Err()
}
func (q *Queries) CatalogGetTemplateSet(ctx context.Context, org, id pgtype.UUID) (AppTemplateSet, error) {
	var v AppTemplateSet
	err := q.db.QueryRow(ctx, `SELECT id,org_id,style_id,set_key,name,archived_at,created_at,updated_at,row_version FROM app.template_sets WHERE org_id=$1 AND id=$2`, org, id).Scan(&v.ID, &v.OrgID, &v.StyleID, &v.SetKey, &v.Name, &v.ArchivedAt, &v.CreatedAt, &v.UpdatedAt, &v.RowVersion)
	return v, err
}
func (q *Queries) CatalogGetLatestTemplateVersion(ctx context.Context, org, setID pgtype.UUID) (AppTemplateVersion, error) {
	var v AppTemplateVersion
	err := q.db.QueryRow(ctx, `SELECT id,org_id,set_id,version_no,layout_schema,frozen_at,created_at,updated_at,row_version FROM app.template_versions WHERE org_id=$1 AND set_id=$2 ORDER BY version_no DESC LIMIT 1`, org, setID).Scan(&v.ID, &v.OrgID, &v.SetID, &v.VersionNo, &v.LayoutSchema, &v.FrozenAt, &v.CreatedAt, &v.UpdatedAt, &v.RowVersion)
	return v, err
}

func (q *Queries) CatalogListTemplateVersions(ctx context.Context, org, setID pgtype.UUID) ([]AppTemplateVersion, error) {
	rows, err := q.db.Query(ctx, `SELECT id,org_id,set_id,version_no,layout_schema,frozen_at,created_at,updated_at,row_version FROM app.template_versions WHERE org_id=$1 AND set_id=$2 ORDER BY version_no`, org, setID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := make([]AppTemplateVersion, 0)
	for rows.Next() {
		var v AppTemplateVersion
		if err := rows.Scan(&v.ID, &v.OrgID, &v.SetID, &v.VersionNo, &v.LayoutSchema, &v.FrozenAt, &v.CreatedAt, &v.UpdatedAt, &v.RowVersion); err != nil {
			return nil, err
		}
		result = append(result, v)
	}
	return result, rows.Err()
}

type CatalogSlotRow struct {
	AppTemplateSlot
	BaseAsset []byte
}

func (q *Queries) CatalogListTemplateSlots(ctx context.Context, org, versionID pgtype.UUID) ([]CatalogSlotRow, error) {
	rows, err := q.db.Query(ctx, `SELECT s.id,s.org_id,s.template_version_id,split_part(s.slot_key,'@',1),s.kind,s.color_code,s.sort_no,s.base_asset_id,s.regions,s.created_at,s.updated_at,s.row_version,
		jsonb_build_object('id',a.id,'kind',a.kind,'state',a.state,'sha256',encode(a.sha256,'hex'),
			'size_bytes',a.size_bytes,'mime_type',a.mime_type,'width_px',a.width_px,'height_px',a.height_px)
		FROM app.template_slots s JOIN app.assets a ON a.org_id=s.org_id AND a.id=s.base_asset_id
		WHERE s.org_id=$1 AND s.template_version_id=$2 AND s.sort_no>=0 ORDER BY s.sort_no,s.id`, org, versionID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := make([]CatalogSlotRow, 0)
	for rows.Next() {
		var v CatalogSlotRow
		if err := rows.Scan(&v.ID, &v.OrgID, &v.TemplateVersionID, &v.SlotKey, &v.Kind, &v.ColorCode, &v.SortNo, &v.BaseAssetID, &v.Regions, &v.CreatedAt, &v.UpdatedAt, &v.RowVersion, &v.BaseAsset); err != nil {
			return nil, err
		}
		result = append(result, v)
	}
	return result, rows.Err()
}

// CatalogOverwriteTemplate 在请求事务内先锁定套图，再整体替换图位。row_version 仅用于防止并发覆盖。
func (q *Queries) CatalogOverwriteTemplate(ctx context.Context, org, id pgtype.UUID, key, name string, expected int64, layout int32, slots json.RawMessage) (AppTemplateSet, error) {
	var set AppTemplateSet
	err := q.db.QueryRow(ctx, `UPDATE app.template_sets SET name=$4,updated_at=clock_timestamp(),row_version=row_version+1
		WHERE org_id=$1 AND id=$2 AND set_key=$3 AND archived_at IS NULL AND ($5::bigint=0 OR row_version=$5)
		RETURNING id,org_id,style_id,set_key,name,archived_at,created_at,updated_at,row_version`, org, id, key, name, expected).
		Scan(&set.ID, &set.OrgID, &set.StyleID, &set.SetKey, &set.Name, &set.ArchivedAt, &set.CreatedAt, &set.UpdatedAt, &set.RowVersion)
	if err != nil {
		return set, err
	}
	current, err := q.CatalogGetLatestTemplateVersion(ctx, org, id)
	if err != nil {
		return set, err
	}
	if current.FrozenAt.Valid {
		// 旧客户端冻结的数据由数据库保护。首次编辑时接入可写记录，以后始终原位更新。
		current, err = q.CatalogCreateTemplateVersion(ctx, AppTemplateVersion{ID: pgtype.UUID{Bytes: uuid.New(), Valid: true}, OrgID: org, SetID: id, VersionNo: current.VersionNo + 1, LayoutSchema: layout})
	} else {
		tag, e := q.db.Exec(ctx, `UPDATE app.template_versions SET layout_schema=$3,updated_at=clock_timestamp(),row_version=row_version+1
			WHERE org_id=$1 AND id=$2 AND frozen_at IS NULL`, org, current.ID, layout)
		err = e
		if err == nil && tag.RowsAffected() != 1 {
			err = pgx.ErrNoRows
		}
	}
	if err != nil {
		return set, err
	}
	// 已出稿的底图还用于识别模特图等类型。换底图时保留其外键，内部用输入不允许的 @ 区分，
	// 对外仍为原图位名。移除的图位用负序号停用，既不能再选，也不会删除已有成图。
	_, err = q.db.Exec(ctx, `WITH incoming AS (
		SELECT x.*, CASE WHEN prior.base_asset_id<>x.base_asset_id AND EXISTS (
			SELECT 1 FROM app.product_images i WHERE i.org_id=$1 AND i.slot_id=prior.id
		) THEN x.slot_key||'@'||x.base_asset_id::text ELSE x.slot_key END AS storage_key
		FROM jsonb_to_recordset($3::jsonb) AS x(slot_key text,kind text,color_code text,sort_no integer,base_asset_id uuid,regions jsonb)
		LEFT JOIN app.template_slots prior ON prior.org_id=$1 AND prior.template_version_id=$2 AND prior.slot_key=x.slot_key
	), removed AS (
		UPDATE app.template_slots s SET sort_no=-1,regions='[]'::jsonb,updated_at=clock_timestamp(),row_version=row_version+1
		WHERE s.org_id=$1 AND s.template_version_id=$2 AND s.sort_no>=0
		AND NOT EXISTS (SELECT 1 FROM incoming x WHERE x.storage_key=s.slot_key)
	)
	INSERT INTO app.template_slots AS s (id,org_id,template_version_id,slot_key,kind,color_code,sort_no,base_asset_id,regions)
	SELECT gen_random_uuid(),$1,$2,storage_key,kind,color_code,sort_no,base_asset_id,regions FROM incoming
	ON CONFLICT (org_id,template_version_id,slot_key) DO UPDATE SET kind=excluded.kind,color_code=excluded.color_code,
	sort_no=excluded.sort_no,base_asset_id=excluded.base_asset_id,regions=excluded.regions,
	updated_at=clock_timestamp(),row_version=s.row_version+1`, org, current.ID, slots)
	return set, err
}

type TemplateBinding struct {
	Previous, Current uuid.UUID
}

// 旧方案只存了当时的图片编号，按同组织、同商品、同套图归并。新编号优先用于恢复套系价。
func (q *Queries) CatalogTemplateBindings(ctx context.Context, org, style uuid.UUID) ([]TemplateBinding, error) {
	rows, err := q.db.Query(ctx, `SELECT v.id,first_value(v.id) OVER (PARTITION BY v.set_id ORDER BY v.version_no DESC)
		FROM app.template_sets t JOIN app.template_versions v ON v.org_id=t.org_id AND v.set_id=t.id
		WHERE t.org_id=$1 AND t.style_id=$2 AND t.archived_at IS NULL ORDER BY v.version_no DESC`, org, style)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var result []TemplateBinding
	for rows.Next() {
		var pair TemplateBinding
		if err = rows.Scan(&pair.Previous, &pair.Current); err != nil {
			return nil, err
		}
		result = append(result, pair)
	}
	return result, rows.Err()
}

func (q *Queries) CatalogCreateTemplateSet(ctx context.Context, v AppTemplateSet) (AppTemplateSet, error) {
	var out AppTemplateSet
	err := q.db.QueryRow(ctx, `INSERT INTO app.template_sets(id,org_id,style_id,set_key,name) VALUES($1,$2,$3,$4,$5) RETURNING id,org_id,style_id,set_key,name,archived_at,created_at,updated_at,row_version`, v.ID, v.OrgID, v.StyleID, v.SetKey, v.Name).Scan(&out.ID, &out.OrgID, &out.StyleID, &out.SetKey, &out.Name, &out.ArchivedAt, &out.CreatedAt, &out.UpdatedAt, &out.RowVersion)
	return out, err
}
func (q *Queries) CatalogCreateTemplateVersion(ctx context.Context, v AppTemplateVersion) (AppTemplateVersion, error) {
	var out AppTemplateVersion
	err := q.db.QueryRow(ctx, `INSERT INTO app.template_versions(id,org_id,set_id,version_no,layout_schema) VALUES($1,$2,$3,$4,$5) RETURNING id,org_id,set_id,version_no,layout_schema,frozen_at,created_at,updated_at,row_version`, v.ID, v.OrgID, v.SetID, v.VersionNo, v.LayoutSchema).Scan(&out.ID, &out.OrgID, &out.SetID, &out.VersionNo, &out.LayoutSchema, &out.FrozenAt, &out.CreatedAt, &out.UpdatedAt, &out.RowVersion)
	return out, err
}
func (q *Queries) CatalogCreateTemplateSlot(ctx context.Context, v AppTemplateSlot) (AppTemplateSlot, error) {
	var out AppTemplateSlot
	err := q.db.QueryRow(ctx, `INSERT INTO app.template_slots(id,org_id,template_version_id,slot_key,kind,color_code,sort_no,base_asset_id,regions) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id,org_id,template_version_id,slot_key,kind,color_code,sort_no,base_asset_id,regions,created_at,updated_at,row_version`, v.ID, v.OrgID, v.TemplateVersionID, v.SlotKey, v.Kind, v.ColorCode, v.SortNo, v.BaseAssetID, v.Regions).Scan(&out.ID, &out.OrgID, &out.TemplateVersionID, &out.SlotKey, &out.Kind, &out.ColorCode, &out.SortNo, &out.BaseAssetID, &out.Regions, &out.CreatedAt, &out.UpdatedAt, &out.RowVersion)
	return out, err
}
func (q *Queries) CatalogArchiveTemplateSet(ctx context.Context, org, id pgtype.UUID) error {
	_, err := q.db.Exec(ctx, `UPDATE app.template_sets SET archived_at=clock_timestamp(),updated_at=clock_timestamp(),row_version=row_version+1 WHERE org_id=$1 AND id=$2 AND archived_at IS NULL`, org, id)
	return err
}

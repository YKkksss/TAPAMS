package db

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"sort"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// PublicationMatrixRequest 是选稿投店矩阵的最小输入。发布稿 ID 同时也是
// SaveDraft 创建的商品 ID，避免桌面端再次维护一份商品映射。
type PublicationMatrixRequest struct {
	DraftID uuid.UUID   `json:"draft_id"`
	ShopIDs []uuid.UUID `json:"shop_ids"`
	Simulation bool     `json:"simulation"`
}

type PublicationMatrixResult struct {
	BatchID        uuid.UUID   `json:"batch_id"`
	PublicationIDs []uuid.UUID `json:"publication_ids"`
	Count          int         `json:"count"`
	Reused         bool        `json:"reused"`
}

type PublicationRow struct {
	ID, BatchID, ProductID, ShopID, StepID uuid.UUID
	ShopName, Platform, Site, ProductTitle, PrintCode, State, StepState, LastError string
	Progress int
	StepVersion int64
	CreatedAt, UpdatedAt time.Time
	RowVersion int64
}

func (q *Queries) CreatePublicationMatrix(ctx context.Context, org, member uuid.UUID, in PublicationMatrixRequest) (PublicationMatrixResult, error) {
	if in.DraftID == uuid.Nil || len(in.ShopIDs) == 0 || len(in.ShopIDs) > 100 {
		return PublicationMatrixResult{}, pgx.ErrNoRows
	}
	seen := make(map[uuid.UUID]struct{}, len(in.ShopIDs))
	for _, id := range in.ShopIDs {
		if id == uuid.Nil {
			return PublicationMatrixResult{}, pgx.ErrNoRows
		}
		if _, ok := seen[id]; ok {
			return PublicationMatrixResult{}, pgx.ErrNoRows
		}
		seen[id] = struct{}{}
	}
	shopIDs := append([]uuid.UUID(nil), in.ShopIDs...)
	sort.Slice(shopIDs, func(i, j int) bool { return strings.Compare(shopIDs[i].String(), shopIDs[j].String()) < 0 })
	hashInput := struct {
		DraftID uuid.UUID   `json:"draft_id"`
		ShopIDs []uuid.UUID `json:"shop_ids"`
	}{in.DraftID, shopIDs}
	raw, err := json.Marshal(hashInput)
	if err != nil {
		return PublicationMatrixResult{}, err
	}
	sum := sha256.Sum256(raw)
	requestKey := "publish:" + in.DraftID.String() + ":" + hex.EncodeToString(sum[:])

	var productExists bool
	if err = q.db.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM app.products WHERE org_id=$1 AND id=$2 AND state <> 'retired')`, org, in.DraftID).Scan(&productExists); err != nil {
		return PublicationMatrixResult{}, err
	}
	if !productExists {
		return PublicationMatrixResult{}, pgx.ErrNoRows
	}
	rows, err := q.db.Query(ctx, `
		SELECT id,platform,site,external_shop_id,name
		FROM app.shops
		WHERE org_id=$1 AND id=ANY($2::uuid[]) AND removed_at IS NULL AND auth_state='active'`, org, shopIDs)
	if err != nil {
		return PublicationMatrixResult{}, err
	}
	shopSnapshots := make(map[uuid.UUID]map[string]any, len(shopIDs))
	for rows.Next() {
		var id uuid.UUID
		var platform, site, externalID, name string
		if err = rows.Scan(&id, &platform, &site, &externalID, &name); err != nil {
			rows.Close()
			return PublicationMatrixResult{}, err
		}
		shopSnapshots[id] = map[string]any{"id": id, "platform": platform, "site": site, "external_shop_id": externalID, "name": name}
	}
	if err = rows.Err(); err != nil {
		rows.Close()
		return PublicationMatrixResult{}, err
	}
	rows.Close()
	if len(shopSnapshots) != len(shopIDs) {
		return PublicationMatrixResult{}, pgx.ErrNoRows
	}

	var existing uuid.UUID
	err = q.db.QueryRow(ctx, `SELECT id FROM app.batches WHERE org_id=$1 AND request_key=$2 AND request_hash=$3`, org, requestKey, sum[:]).Scan(&existing)
	if err == nil {
		ids, listErr := q.publicationIDs(ctx, org, existing)
		if listErr != nil {
			return PublicationMatrixResult{}, listErr
		}
		return PublicationMatrixResult{BatchID: existing, PublicationIDs: ids, Count: len(ids), Reused: true}, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return PublicationMatrixResult{}, err
	}

	batchID := uuid.New()
	mode := "prepared"
	if in.Simulation { mode = "simulation" }
	selection, _ := json.Marshal(map[string]any{"draft_id": in.DraftID, "shop_ids": shopIDs, "mode": mode})
	if _, err = q.db.Exec(ctx, `INSERT INTO app.batches(id,org_id,kind,request_key,request_hash,created_by,selection,state) VALUES($1,$2,'publish',$3,$4,$5,$6,'created')`, batchID, org, requestKey, sum[:], member, selection); err != nil {
		return PublicationMatrixResult{}, err
	}
	result := PublicationMatrixResult{BatchID: batchID}
	for _, shopID := range shopIDs {
		stepID, publicationID := uuid.New(), uuid.New()
		input, _ := json.Marshal(map[string]any{"draft_id": in.DraftID, "shop_id": shopID, "mode": mode, "real_publish": false})
		executor, state := "human", "waiting_human"
		if in.Simulation { executor, state = "simulation", "queued" }
		if _, err = q.db.Exec(ctx, `INSERT INTO app.steps(id,org_id,batch_id,step_key,kind,executor,shop_id,state,input,progress) VALUES($1,$2,$3,$4,'publish',$5,$6,$7,$8,0)`, stepID, org, batchID, "shop-"+shopID.String(), executor, shopID, state, input); err != nil {
			return PublicationMatrixResult{}, err
		}
		shopSnapshot, _ := json.Marshal(shopSnapshots[shopID])
		if _, err = q.db.Exec(ctx, `INSERT INTO app.publications(id,org_id,batch_id,product_id,shop_id,step_id,state,shop_snapshot) VALUES($1,$2,$3,$4,$5,$6,'queued',$7)`, publicationID, org, batchID, in.DraftID, shopID, stepID, shopSnapshot); err != nil {
			return PublicationMatrixResult{}, err
		}
		result.PublicationIDs = append(result.PublicationIDs, publicationID)
	}
	result.Count = len(result.PublicationIDs)
	if in.Simulation {
		if err = q.simulatePublicationMatrix(ctx, org, batchID, shopSnapshots); err != nil { return PublicationMatrixResult{}, err }
	}
	return result, nil
}

// simulatePublicationMatrix 只写入 TAPAMS 内部模拟回执，绝不调用平台或妙手接口。
// 为了让核心流程可重复验收，名称或外部 ID 含有“模拟失败”/FAIL- 的店铺会得到可重现的失败结果。
func (q *Queries) simulatePublicationMatrix(ctx context.Context, org, batchID uuid.UUID, shops map[uuid.UUID]map[string]any) error {
	for shopID, snapshot := range shops {
		name, _ := snapshot["name"].(string)
		externalID, _ := snapshot["external_shop_id"].(string)
		failed := strings.Contains(name, "模拟失败") || strings.HasPrefix(strings.ToUpper(externalID), "FAIL-")
		var state, pubState, reason string
		var result []byte
		if failed {
			state, pubState, reason = "failed", "failed", "模拟发布失败：店铺标识命中失败样本，请检查店铺资料后重试"
			result = []byte(`{"simulated":true,"receipt_id":"SIM-FAILED"}`)
		} else {
			state, pubState = "succeeded", "published"
			result = []byte(`{"simulated":true}`)
		}
		if _, err := q.db.Exec(ctx, `
			UPDATE app.steps SET state=$3,last_error=NULLIF($4,''),result=$5,progress=100,finished_at=clock_timestamp(),updated_at=clock_timestamp(),row_version=row_version+1
			WHERE org_id=$1 AND batch_id=$2 AND shop_id=$6 AND kind='publish'`, org, batchID, state, reason, result, shopID); err != nil { return err }
		if _, err := q.db.Exec(ctx, `
			UPDATE app.publications SET state=$3,updated_at=clock_timestamp(),row_version=row_version+1
			WHERE org_id=$1 AND batch_id=$2 AND shop_id=$4`, org, batchID, pubState, shopID); err != nil { return err }
	}
	_, err := q.db.Exec(ctx, `
		UPDATE app.batches SET state=CASE WHEN EXISTS (SELECT 1 FROM app.publications WHERE org_id=$1 AND batch_id=$2 AND state='failed') THEN 'partial_failed' ELSE 'succeeded' END,
		finished_at=clock_timestamp(),updated_at=clock_timestamp(),row_version=row_version+1 WHERE org_id=$1 AND id=$2`, org, batchID)
	return err
}

func (q *Queries) publicationIDs(ctx context.Context, org, batchID uuid.UUID) ([]uuid.UUID, error) {
	rows, err := q.db.Query(ctx, `SELECT id FROM app.publications WHERE org_id=$1 AND batch_id=$2 ORDER BY created_at,id`, org, batchID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var ids []uuid.UUID
	for rows.Next() {
		var id uuid.UUID
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}

func (q *Queries) ListPublications(ctx context.Context, org uuid.UUID, state string) ([]PublicationRow, error) {
	rows, err := q.db.Query(ctx, `
		SELECT p.id,p.batch_id,p.product_id,p.shop_id,p.step_id,sh.name,sh.platform,sh.site,pr.title_th,pc.code,p.state,
		       st.state,coalesce(st.last_error,''),st.progress,st.row_version,p.created_at,p.updated_at,p.row_version
		FROM app.publications p
		JOIN app.shops sh ON sh.org_id=p.org_id AND sh.id=p.shop_id
		JOIN app.products pr ON pr.org_id=p.org_id AND pr.id=p.product_id
		JOIN app.print_codes pc ON pc.org_id=pr.org_id AND pc.id=pr.print_code_id
		JOIN app.steps st ON st.org_id=p.org_id AND st.id=p.step_id
		WHERE p.org_id=$1 AND ($2='' OR p.state=$2)
		ORDER BY p.updated_at DESC,p.id DESC`, org, state)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := make([]PublicationRow, 0)
	for rows.Next() {
		var v PublicationRow
		if err := rows.Scan(&v.ID,&v.BatchID,&v.ProductID,&v.ShopID,&v.StepID,&v.ShopName,&v.Platform,&v.Site,&v.ProductTitle,&v.PrintCode,&v.State,&v.StepState,&v.LastError,&v.Progress,&v.StepVersion,&v.CreatedAt,&v.UpdatedAt,&v.RowVersion); err != nil {
			return nil, err
		}
		result = append(result, v)
	}
	return result, rows.Err()
}

func (q *Queries) GetPublication(ctx context.Context, org, id uuid.UUID) (PublicationRow, error) {
	rows, err := q.ListPublications(ctx, org, "")
	if err != nil {
		return PublicationRow{}, err
	}
	for _, row := range rows {
		if row.ID == id {
			return row, nil
		}
	}
	return PublicationRow{}, pgx.ErrNoRows
}

// RetryPreparedPublication 只重置尚未接入第三方发布的内部准备任务。
// real_publish=true 或已进入外部调用链的记录不会被此方法触碰。
func (q *Queries) RetryPreparedPublication(ctx context.Context, org, id uuid.UUID, stepVersion int64) error {
	var publicationID uuid.UUID
	err := q.db.QueryRow(ctx, `
		WITH reset_step AS (
			UPDATE app.steps st SET state='waiting_human',progress=0,last_error=NULL,result=NULL,updated_at=clock_timestamp(),row_version=st.row_version+1
			WHERE st.org_id=$1 AND st.row_version=$3 AND st.state='failed'
			  AND st.input->>'real_publish'='false'
			  AND st.id=(SELECT p.step_id FROM app.publications p WHERE p.org_id=$1 AND p.id=$2 AND p.state='failed')
			RETURNING st.id
		)
		UPDATE app.publications p SET state='queued',updated_at=clock_timestamp(),row_version=p.row_version+1
		FROM reset_step s WHERE p.org_id=$1 AND p.id=$2 AND p.step_id=s.id
		RETURNING p.id`, org, id, stepVersion).Scan(&publicationID)
	if errors.Is(err, pgx.ErrNoRows) {
		return pgx.ErrNoRows
	}
	return err
}

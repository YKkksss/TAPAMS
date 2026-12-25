package db

import (
	"context"
	"encoding/json"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
)

// ComplianceReviewSummary 是印花版本在审核和发号后的只读汇总。
type ComplianceReviewSummary struct {
	Decision string
	Reason   string
	Code     string
	States   []byte
}

type DesignFaceFacts struct {
	Count       int
	AssetsReady bool
	Quality     []byte
	Assets      []byte
}

func (q *Queries) GetDesignFaceFacts(ctx context.Context, org, version pgtype.UUID) (DesignFaceFacts, error) {
	var row DesignFaceFacts
	err := q.db.QueryRow(ctx, `SELECT count(*)::int,COALESCE(bool_and(a.state='ready' AND (a.kind='print_art' OR
		(a.kind='source' AND EXISTS(SELECT 1 FROM app.source_images i WHERE i.org_id=f.org_id AND i.id=f.reference_image_id AND i.asset_id=a.id)))),false),
		COALESCE(jsonb_agg(f.quality) FILTER (WHERE f.id IS NOT NULL),'[]'::jsonb),
		COALESCE(jsonb_agg(jsonb_build_object(
			'mime_type',a.mime_type,'size_bytes',a.size_bytes,'width_px',a.width_px,
			'height_px',a.height_px,'dpi_x',a.dpi_x,'dpi_y',a.dpi_y,'has_alpha',a.has_alpha
		)) FILTER (WHERE f.id IS NOT NULL),'[]'::jsonb)
		FROM app.design_faces f JOIN app.assets a ON a.org_id=f.org_id AND a.id=f.art_asset_id
		WHERE f.org_id=$1 AND f.design_version_id=$2`, org, version).Scan(&row.Count, &row.AssetsReady, &row.Quality, &row.Assets)
	return row, err
}

func (q *Queries) GetLatestInspectionPolicy(ctx context.Context, org pgtype.UUID) (AppInspectionPolicy, error) {
	var row AppInspectionPolicy
	err := q.db.QueryRow(ctx, `SELECT id,org_id,version_no,check_enabled,ip_enabled,ip_integration_id,rule_set_version,scope,created_by,created_at
		FROM app.inspection_policies WHERE org_id=$1 ORDER BY version_no DESC LIMIT 1`, org).Scan(
		&row.ID, &row.OrgID, &row.VersionNo, &row.CheckEnabled, &row.IpEnabled, &row.IpIntegrationID,
		&row.RuleSetVersion, &row.Scope, &row.CreatedBy, &row.CreatedAt,
	)
	return row, err
}

func (q *Queries) CreateInspectionPolicy(ctx context.Context, row AppInspectionPolicy) (AppInspectionPolicy, error) {
	var out AppInspectionPolicy
	err := q.db.QueryRow(ctx, `INSERT INTO app.inspection_policies
		(id,org_id,version_no,check_enabled,ip_enabled,ip_integration_id,rule_set_version,scope,created_by)
		VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)
		RETURNING id,org_id,version_no,check_enabled,ip_enabled,ip_integration_id,rule_set_version,scope,created_by,created_at`,
		row.ID, row.OrgID, row.VersionNo, row.CheckEnabled, row.IpEnabled, row.IpIntegrationID,
		row.RuleSetVersion, row.Scope, row.CreatedBy).Scan(
		&out.ID, &out.OrgID, &out.VersionNo, &out.CheckEnabled, &out.IpEnabled, &out.IpIntegrationID,
		&out.RuleSetVersion, &out.Scope, &out.CreatedBy, &out.CreatedAt,
	)
	return out, err
}

func (q *Queries) GetDesignVersionState(ctx context.Context, org, version pgtype.UUID) (string, error) {
	var state string
	err := q.db.QueryRow(ctx, `SELECT state FROM app.design_versions WHERE org_id=$1 AND id=$2 FOR UPDATE`, org, version).Scan(&state)
	return state, err
}

func (q *Queries) CreateInspectionBatchStep(ctx context.Context, org, member, batchID, stepID pgtype.UUID, requestKey string, requestHash []byte, input json.RawMessage) error {
	if _, err := q.db.Exec(ctx, `INSERT INTO app.batches(id,org_id,kind,request_key,request_hash,created_by,selection,state)
		VALUES($1,$2,'inspect',$3,$4,$5,$6,'running')`, batchID, org, requestKey, requestHash, member, input); err != nil {
		return err
	}
	_, err := q.db.Exec(ctx, `INSERT INTO app.steps(id,org_id,batch_id,step_key,kind,executor,state,input)
		VALUES($1,$2,$3,'compliance-review','inspect','human','waiting_human',$4)`, stepID, org, batchID, input)
	return err
}

// CompleteInspectionBatch 在审核事务成功后收尾同步创建的审核任务。
func (q *Queries) CompleteInspectionBatch(ctx context.Context, org, batchID, stepID pgtype.UUID, result json.RawMessage) error {
	stepTag, err := q.db.Exec(ctx, `UPDATE app.steps
		SET state='succeeded',progress=100,result=$4,last_error=NULL,updated_at=clock_timestamp(),row_version=row_version+1
		WHERE org_id=$1 AND id=$2 AND batch_id=$3 AND state='waiting_human'`, org, stepID, batchID, result)
	if err != nil {
		return err
	}
	if stepTag.RowsAffected() != 1 {
		return pgx.ErrNoRows
	}
	_, err = q.db.Exec(ctx, `UPDATE app.batches
		SET state='succeeded',finished_at=clock_timestamp(),updated_at=clock_timestamp(),row_version=row_version+1
		WHERE org_id=$1 AND id=$2 AND state='running'`, org, batchID)
	return err
}

// RepairCompletedInspectionBatches 收尾历史上已经生成审核结果但未更新任务状态的批次。
// 仅匹配同组织、同 request_key 且已有 reviews 的审核批次，不触碰真正等待人工的记录。
func (q *Queries) RepairCompletedInspectionBatches(ctx context.Context, org pgtype.UUID) error {
	_, err := q.db.Exec(ctx, `WITH reviewed AS (
		SELECT b.id,b.org_id
		FROM app.batches b
		JOIN app.reviews r ON r.org_id=b.org_id AND r.request_key=b.request_key
		WHERE b.org_id=$1 AND b.kind='inspect' AND b.state='running'
	)
	UPDATE app.steps s SET state='succeeded',progress=100,last_error=NULL,updated_at=clock_timestamp(),row_version=s.row_version+1
	FROM reviewed b
	WHERE s.org_id=b.org_id AND s.batch_id=b.id AND s.kind='inspect' AND s.state='waiting_human'`, org)
	if err != nil {
		return err
	}
	_, err = q.db.Exec(ctx, `UPDATE app.batches b SET state='succeeded',finished_at=clock_timestamp(),updated_at=clock_timestamp(),row_version=b.row_version+1
	WHERE b.org_id=$1 AND b.kind='inspect' AND b.state='running'
	  AND EXISTS (SELECT 1 FROM app.reviews r WHERE r.org_id=b.org_id AND r.request_key=b.request_key)
	  AND NOT EXISTS (SELECT 1 FROM app.steps s WHERE s.org_id=b.org_id AND s.batch_id=b.id AND s.state NOT IN ('succeeded','failed','cancelled'))`, org)
	return err
}

func (q *Queries) CreateInspection(ctx context.Context, id, org, designVersion, policy, step pgtype.UUID, target, kind, state string, evidence json.RawMessage) error {
	_, err := q.db.Exec(ctx, `INSERT INTO app.inspections
		(id,org_id,design_version_id,policy_id,step_id,target,kind,state,evidence,finished_at)
		VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,clock_timestamp())`, id, org, designVersion, policy, step, target, kind, state, evidence)
	return err
}

func (q *Queries) GetReviewByRequestKey(ctx context.Context, org pgtype.UUID, requestKey string) (ComplianceReviewSummary, error) {
	var row ComplianceReviewSummary
	err := q.db.QueryRow(ctx, `SELECT r.decision,COALESCE(r.reason,''),COALESCE(pc.code,''),
		COALESCE((SELECT jsonb_object_agg(i.kind,i.state)::text FROM app.inspections i
			WHERE i.org_id=r.org_id AND i.design_version_id=r.design_version_id),'{}')
		FROM app.reviews r LEFT JOIN app.print_codes pc ON pc.org_id=r.org_id AND pc.review_id=r.id
		WHERE r.org_id=$1 AND r.request_key=$2`, org, requestKey).Scan(&row.Decision, &row.Reason, &row.Code, &row.States)
	return row, err
}

func (q *Queries) CreateReview(ctx context.Context, id, org, version, reviewer pgtype.UUID, decision, reason, snapshot, requestKey string) error {
	_, err := q.db.Exec(ctx, `INSERT INTO app.reviews
		(id,org_id,design_version_id,reviewer_id,decision,reason,evidence_snapshot,request_key)
		VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8)`, id, org, version, reviewer, decision, reason, snapshot, requestKey)
	return err
}

func (q *Queries) SetDesignVersionState(ctx context.Context, org, version pgtype.UUID, state string) error {
	_, err := q.db.Exec(ctx, `UPDATE app.design_versions SET state=$3,updated_at=clock_timestamp(),row_version=row_version+1,
		frozen_at=CASE WHEN $3='approved' THEN clock_timestamp() ELSE frozen_at END
		WHERE org_id=$1 AND id=$2`, org, version, state)
	return err
}

type PrintSequenceRow struct {
	ID        pgtype.UUID
	NextValue string
	MinWidth  int16
	Enabled   bool
}

func (q *Queries) EnsurePrintSequence(ctx context.Context, org pgtype.UUID) (PrintSequenceRow, error) {
	_, err := q.db.Exec(ctx, `INSERT INTO app.print_sequences(id,org_id,series_key,next_value,min_width,enabled)
		VALUES(gen_random_uuid(),$1,'default',100001,6,true)
		ON CONFLICT (org_id,series_key) DO UPDATE SET
			next_value=GREATEST(app.print_sequences.next_value,100001),
			min_width=GREATEST(app.print_sequences.min_width,6)`, org)
	if err != nil {
		return PrintSequenceRow{}, err
	}
	var row PrintSequenceRow
	err = q.db.QueryRow(ctx, `SELECT id,next_value::text,min_width,enabled FROM app.print_sequences
		WHERE org_id=$1 AND series_key='default' FOR UPDATE`, org).Scan(&row.ID, &row.NextValue, &row.MinWidth, &row.Enabled)
	return row, err
}

func (q *Queries) AdvancePrintSequence(ctx context.Context, org, id pgtype.UUID) error {
	_, err := q.db.Exec(ctx, `UPDATE app.print_sequences SET next_value=next_value+1,updated_at=clock_timestamp(),row_version=row_version+1 WHERE org_id=$1 AND id=$2`, org, id)
	return err
}

func (q *Queries) CreatePrintCode(ctx context.Context, id, org pgtype.UUID, code string, version, review, sequence pgtype.UUID) error {
	_, err := q.db.Exec(ctx, `INSERT INTO app.print_codes(id,org_id,code,design_version_id,review_id,sequence_id,issued_at)
		VALUES($1,$2,$3,$4,$5,$6,clock_timestamp())`, id, org, code, version, review, sequence)
	return err
}

func (q *Queries) GetDesignComplianceSummary(ctx context.Context, org, version pgtype.UUID) (ComplianceReviewSummary, error) {
	var row ComplianceReviewSummary
	err := q.db.QueryRow(ctx, `SELECT COALESCE(r.decision,''),COALESCE(r.reason,''),COALESCE(pc.code,''),
		COALESCE((SELECT jsonb_object_agg(i.kind,i.state)::text FROM app.inspections i
			WHERE i.org_id=$1 AND i.design_version_id=$2),'{}')
		FROM (SELECT 1) x LEFT JOIN app.reviews r ON r.org_id=$1 AND r.design_version_id=$2
		LEFT JOIN app.print_codes pc ON pc.org_id=r.org_id AND pc.review_id=r.id LIMIT 1`, org, version).Scan(&row.Decision, &row.Reason, &row.Code, &row.States)
	return row, err
}

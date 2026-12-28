package db

import (
	"context"
	"encoding/json"
	"errors"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"strconv"
	"time"
)

// 现成印花直接关联已核验的来源资产，不再复制一份文件。调用方已锁定来源。
func (q *Queries) UploadedVersion(ctx context.Context, p RecordIntentParams) (uuid.UUID, error) {
	org := uuid.UUID(p.OrgID.Bytes)
	sources := []uuid.UUID{uuid.UUID(p.PrimaryID.Bytes)}
	if p.FaceMode == "pair" {
		sources = append(sources, uuid.UUID(p.SecondaryID.Bytes))
	}
	version := uuid.NewSHA1(org, []byte("upload:"+p.FaceMode+sources[0].String()+uuid.UUID(p.SecondaryID.Bytes).String()))
	design := uuid.New()
	tag, err := q.db.Exec(ctx, `INSERT INTO app.designs(id,org_id,source_id,origin,label)
 SELECT $1,$2,id,'uploaded',COALESCE(metadata->>'name','本地印花') FROM app.source_items WHERE org_id=$2 AND id=$3
 AND NOT EXISTS(SELECT 1 FROM app.design_versions WHERE org_id=$2 AND id=$4)`, design, org, sources[0], version)
	if err != nil || tag.RowsAffected() == 0 {
		return version, err
	}
	_, err = q.db.Exec(ctx, `INSERT INTO app.design_versions(id,org_id,design_id,version_no,face_mode,state,created_by)
 VALUES($1,$2,$3,1,$4,'draft',$5)`, version, org, design, p.FaceMode, p.CreatedBy)
	if err != nil {
		return uuid.Nil, err
	}
	for i, source := range sources {
		side := p.FaceMode
		if side == "pair" {
			side = []string{"front", "back"}[i]
		}
		tag, err = q.db.Exec(ctx, `INSERT INTO app.design_faces(id,org_id,design_version_id,side,art_asset_id,reference_image_id,quality)
 SELECT $1,$2,$3,$4,si.asset_id,si.id,'{"origin":"uploaded"}' FROM app.source_images si
 JOIN app.assets a ON a.org_id=si.org_id AND a.id=si.asset_id AND a.state='ready' AND a.kind='source'
 WHERE si.org_id=$2 AND si.source_id=$5 AND si.sort_no=0`, uuid.New(), org, version, side, source)
		if err != nil {
			return uuid.Nil, err
		}
		if tag.RowsAffected() != 1 {
			return uuid.Nil, pgx.ErrNoRows
		}
	}
	return version, nil
}

// 创作中心以批次保存提交参数，一个步骤对应同一参考版本的一个完整候选。
type CreativeFace struct {
	Region    *PrintRegion `json:"region,omitempty"`
	Side      string       `json:"side"`
	Asset     uuid.UUID    `json:"art_asset_id"`
	Reference *uuid.UUID   `json:"reference_image_id,omitempty"`
	// Placement 仅用于读取历史记录；新抠图和新裂变由商品模板可印区决定，不再写入。
	Placement json.RawMessage `json:"placement,omitempty"`
	Quality   json.RawMessage `json:"quality,omitempty"`
}
type CreativeInput struct {
	Version     *uuid.UUID     `json:"version_id,omitempty"`
	Source      *uuid.UUID     `json:"source_id,omitempty"`
	Label       string         `json:"label"`
	Mode        string         `json:"face_mode"`
	Faces       []CreativeFace `json:"faces"`
	Slot        int            `json:"slot"`
	PairGroupID *uuid.UUID     `json:"pair_group_id,omitempty"`
	VariantNo   int            `json:"variant_no,omitempty"`
}
type CreativeResult struct {
	Faces   []CreativeFace `json:"faces"`
	Version *uuid.UUID     `json:"version_id,omitempty"`
	Width   int            `json:"width"`
	Height  int            `json:"height"`
	Elapsed int64          `json:"elapsed_ms"`
	Cost    int64          `json:"cost_micros"`
}
type CreativeStep struct {
	CanRecheck bool            `json:"can_recheck"`
	Checking   bool            `json:"checking"`
	RequestID  string          `json:"provider_request_id,omitempty"`
	ID         uuid.UUID       `json:"id"`
	State      string          `json:"state"`
	Input      CreativeInput   `json:"input"`
	Result     *CreativeResult `json:"result,omitempty"`
	Error      string          `json:"error,omitempty"`
}
type CreativeJob struct {
	ID       uuid.UUID       `json:"id"`
	Member   uuid.UUID       `json:"created_by"`
	Created  time.Time       `json:"created_at"`
	Settings json.RawMessage `json:"settings"`
	State    string          `json:"state"`
	Steps    []CreativeStep  `json:"steps"`
}

func (q *Queries) CreativeReference(ctx context.Context, org, id uuid.UUID) (CreativeInput, error) {
	var r CreativeInput
	err := q.db.QueryRow(ctx, `SELECT v.id,d.source_id,coalesce(d.label,'印花'),v.face_mode,
 jsonb_agg(jsonb_build_object('region',jsonb_build_object('part',coalesce(pr.part,CASE WHEN f.side='back' THEN '后背大图' ELSE '前胸大图' END),'link_group',pr.link_group,'position',pr.position,'revision',coalesce(pr.row_version,0)),'side',f.side,'art_asset_id',f.art_asset_id,'reference_image_id',f.reference_image_id,'placement',f.placement,'quality',f.quality) ORDER BY f.side DESC)
 FROM app.design_versions v JOIN app.designs d ON d.org_id=v.org_id AND d.id=v.design_id
 JOIN app.design_faces f ON f.org_id=v.org_id AND f.design_version_id=v.id
 LEFT JOIN app.print_regions pr ON pr.org_id=f.org_id AND pr.face_id=f.id
 JOIN app.assets a ON a.org_id=f.org_id AND a.id=f.art_asset_id AND a.state='ready'
 WHERE v.org_id=$1 AND v.id=$2 AND v.state NOT IN ('rejected','retired') AND d.archived_at IS NULL
 GROUP BY v.id,d.id`, org, id).Scan(&r.Version, &r.Source, &r.Label, &r.Mode, &r.Faces)
	return r, err
}
func (q *Queries) CreateCreative(ctx context.Context, org, member, id uuid.UUID, key string, digest []byte, settings []byte, inputs []CreativeInput) (uuid.UUID, error) {
	tag, err := q.db.Exec(ctx, `INSERT INTO app.batches(id,org_id,kind,request_key,request_hash,created_by,selection,state)
 VALUES($1,$2,'generate',$3,$4,$5,$6,'running') ON CONFLICT(org_id,request_key) DO NOTHING`, id, org, key, digest, member, settings)
	if err != nil {
		return uuid.Nil, err
	}
	if tag.RowsAffected() == 0 {
		err = q.db.QueryRow(ctx, `SELECT id FROM app.batches WHERE org_id=$1 AND request_key=$2 AND request_hash=$3 AND created_by=$4 AND kind='generate'`, org, key, digest, member).Scan(&id)
		return id, err
	}
	for _, ref := range inputs {
		step := uuid.New()
		_, err = q.db.Exec(ctx, `INSERT INTO app.steps(id,org_id,batch_id,step_key,kind,executor,state,input)
 VALUES($1,$2,$3,$4,'generate','cloud','waiting_external',$5)`, step, org, id, "studio:"+step.String(), ref)
		if err != nil {
			return uuid.Nil, err
		}
	}
	return id, nil
}

// CreateExtractionPreparation 先登记抠图任务，布局分析由 API 后台队列异步完成。
// 分析步骤使用 kind='extract' + state='waiting_external' 以符合数据库约束且不触发通用 Outbox；
// 分析完成后会保留已完成的分析步骤，并按识别出的每个印面派生独立抠图步骤。
func (q *Queries) CreateExtractionPreparation(ctx context.Context, org, member, id uuid.UUID, key string, digest []byte, settings []byte, input CreativeInput) (uuid.UUID, error) {
	tag, err := q.db.Exec(ctx, `INSERT INTO app.batches(id,org_id,kind,request_key,request_hash,created_by,selection,state)
VALUES($1,$2,'generate',$3,$4,$5,$6,'running') ON CONFLICT(org_id,request_key) DO NOTHING`, id, org, key, digest, member, settings)
	if err != nil {
		return uuid.Nil, err
	}
	if tag.RowsAffected() == 0 {
		err = q.db.QueryRow(ctx, `SELECT id FROM app.batches WHERE org_id=$1 AND request_key=$2 AND request_hash=$3 AND created_by=$4 AND kind='generate'`, org, key, digest, member).Scan(&id)
		return id, err
	}
	_, err = q.db.Exec(ctx, `INSERT INTO app.steps(id,org_id,batch_id,step_key,kind,executor,state,input)
VALUES($1,$2,$3,$4,'extract','cloud','waiting_external',$5)`, uuid.New(), org, id, "analysis:"+id.String(), input)
	if err != nil {
		return uuid.Nil, err
	}
	return id, nil
}

// TakeExtractionAnalysis 领取一个待分析的抠图前置任务。
// 通过 kind='extract' 与 step_key 前缀严格隔离，不与算舟生图步骤或本地抠图步骤冲突。
func (q *Queries) TakeExtractionAnalysis(ctx context.Context, org uuid.UUID) (CreativeWork, error) {
	w := CreativeWork{Org: org}
	err := q.db.QueryRow(ctx, `WITH next AS (
 SELECT s.id,b.selection,b.created_by FROM app.steps s JOIN app.batches b ON b.org_id=s.org_id AND b.id=s.batch_id
 WHERE s.org_id=$1 AND s.kind='extract' AND s.step_key LIKE 'analysis:%' AND b.selection->>'mode'='extract'
   AND (s.state='waiting_external' OR (s.state='running' AND s.updated_at < now()-interval '15 minutes'))
 ORDER BY s.created_at,s.id FOR UPDATE OF s SKIP LOCKED LIMIT 1)
 UPDATE app.steps s SET state='running',updated_at=now(),row_version=s.row_version+1,progress=5
 FROM next WHERE s.id=next.id AND s.org_id=$1
 RETURNING s.batch_id,s.id,s.input,s.row_version,next.selection,next.created_by,s.result`, org).Scan(&w.Batch, &w.Step, &w.Input, &w.Epoch, &w.Settings, &w.Member, &w.Probe)
	return w, err
}

// PromoteExtractionAnalysis 标记前置分析步骤完成，并为每个识别面板派生独立的 AI 抠图步骤。
func (q *Queries) PromoteExtractionAnalysis(ctx context.Context, w CreativeWork, inputs []CreativeInput) error {
	if len(inputs) == 0 {
		return errors.New("缺少可派生的抠图面板")
	}
	tag, err := q.db.Exec(ctx, `UPDATE app.steps SET state='succeeded',progress=100,last_error=NULL,updated_at=now(),row_version=row_version+1
WHERE org_id=$1 AND id=$2 AND row_version=$3 AND kind='extract' AND step_key LIKE 'analysis:%' AND state='running'`, w.Org, w.Step, w.Epoch)
	if err != nil {
		return err
	}
	if tag.RowsAffected() != 1 {
		return pgx.ErrNoRows
	}
	for _, input := range inputs {
		step := uuid.New()
		_, err = q.db.Exec(ctx, `INSERT INTO app.steps(id,org_id,batch_id,step_key,kind,executor,state,input)
VALUES($1,$2,$3,$4,'generate','cloud','waiting_external',$5)`, step, w.Org, w.Batch, "studio:"+step.String(), input)
		if err != nil {
			return err
		}
	}
	_, err = q.RefreshBatch(ctx, RefreshBatchParams{OrgID: pgtype.UUID{Bytes: w.Org, Valid: true}, ID: pgtype.UUID{Bytes: w.Batch, Valid: true}})
	return err
}

// FailExtractionAnalysis 记录前置分析失败，供任务中心展示可读原因。
func (q *Queries) FailExtractionAnalysis(ctx context.Context, w CreativeWork, reason string) error {
	tag, err := q.db.Exec(ctx, `UPDATE app.steps SET state='failed',progress=0,last_error=$4,updated_at=now(),row_version=row_version+1
WHERE org_id=$1 AND id=$2 AND row_version=$3 AND kind='extract' AND step_key LIKE 'analysis:%' AND state='running'`, w.Org, w.Step, w.Epoch, reason)
	if err != nil {
		return err
	}
	if tag.RowsAffected() != 1 {
		return pgx.ErrNoRows
	}
	_, err = q.RefreshBatch(ctx, RefreshBatchParams{OrgID: pgtype.UUID{Bytes: w.Org, Valid: true}, ID: pgtype.UUID{Bytes: w.Batch, Valid: true}})
	return err
}

// RetryExtractionAnalysis 将失败的抠图前置分析步骤重新放回等待分析状态，避免进入通用 Outbox 队列。
func (q *Queries) RetryExtractionAnalysis(ctx context.Context, org, step uuid.UUID, version int64) (int64, error) {
	tag, err := q.db.Exec(ctx, `UPDATE app.steps SET state='waiting_external',progress=0,last_error=NULL,result=NULL,run_after=now(),updated_at=now(),row_version=row_version+1
WHERE org_id=$1 AND id=$2 AND row_version=$3 AND kind='extract' AND step_key LIKE 'analysis:%' AND state='failed'`, org, step, version)
	if err != nil {
		return 0, err
	}
	return tag.RowsAffected(), nil
}

// CreativeExtractionStatus 返回某个商品的抠图任务状态。
// 处理中覆盖前置分析与真实抠图；成功只统计真实抠图完成，避免“分析成功但抠图失败”误报为已成功。
func (q *Queries) CreativeExtractionStatus(ctx context.Context, org uuid.UUID, productID string) (active, succeeded bool, err error) {
	err = q.db.QueryRow(ctx, `
SELECT
  COALESCE(bool_or(s.state IN ('blocked','queued','running','waiting_external','waiting_device','uncertain')),false),
  COALESCE(bool_or(s.kind='generate' AND s.state='succeeded'),false)
FROM app.batches b
JOIN app.steps s ON s.org_id=b.org_id AND s.batch_id=b.id
WHERE b.org_id=$1 AND b.kind='generate' AND b.selection->>'mode'='extract'
  AND s.kind IN ('extract','generate')
  AND b.selection->>'product_id'=$2`, org, productID).Scan(&active, &succeeded)
	return
}
func (q *Queries) CreativeHistory(ctx context.Context, org, id uuid.UUID, before time.Time) ([]CreativeJob, error) {
	rows, err := q.db.Query(ctx, `SELECT b.id,b.created_by,b.created_at,b.selection,b.state,
 jsonb_agg(jsonb_build_object('id',s.id,'state',s.state,'input',CASE WHEN b.selection->>'mode'='variation'
 THEN jsonb_set(s.input,'{label}','"印花裂变"'::jsonb) ELSE s.input END,
 'result',CASE WHEN s.state='succeeded' THEN s.result END,'error',coalesce(s.last_error,''),
 'provider_request_id',s.result->>'request_id',
 'can_recheck',s.state='uncertain' AND s.result ? 'cipher' AND NOT (s.result @> '{"scheduled":true}'),
 'checking',s.result ? 'cipher' AND (s.state='running' OR (s.state='uncertain' AND s.result @> '{"scheduled":true}')))
 ORDER BY s.created_at,s.input->>'label',(s.input->>'slot')::int)
 FROM (SELECT * FROM app.batches WHERE org_id=$1 AND kind='generate' AND request_key LIKE 'studio:%'
 AND ($2::uuid IS NULL OR id=$2) AND created_at<$3 ORDER BY created_at DESC LIMIT 12) b
 JOIN app.steps s ON s.org_id=b.org_id AND s.batch_id=b.id
  AND (s.kind='generate' OR NOT EXISTS (SELECT 1 FROM app.steps g WHERE g.org_id=b.org_id AND g.batch_id=b.id AND g.kind='generate'))
 GROUP BY b.id,b.created_by,b.created_at,b.selection,b.state ORDER BY b.created_at DESC`, org, nullableID(id), before)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	jobs := []CreativeJob{}
	for rows.Next() {
		var j CreativeJob
		if err = rows.Scan(&j.ID, &j.Member, &j.Created, &j.Settings, &j.State, &j.Steps); err != nil {
			return nil, err
		}
		jobs = append(jobs, j)
	}
	return jobs, rows.Err()
}
func nullableID(id uuid.UUID) *uuid.UUID {
	if id == uuid.Nil {
		return nil
	}
	return &id
}
func (q *Queries) CreativeControl(ctx context.Context, org, batch uuid.UUID, retry bool, only ...uuid.UUID) error {
	var step uuid.UUID
	if retry && len(only) > 0 {
		step = only[0]
	}
	from, to := "waiting_external", "cancelled"
	if retry {
		from, to = "failed", "waiting_external"
	}
	tag, err := q.db.Exec(ctx, `UPDATE app.steps SET state=$3,last_error=NULL,result=NULL,run_after=now(),updated_at=now(),row_version=row_version+1
 WHERE org_id=$1 AND batch_id=$2 AND state=$4 AND ($5::uuid IS NULL OR id=$5)
   AND ((kind='generate' AND step_key LIKE 'studio:%') OR (kind='extract' AND step_key LIKE 'analysis:%'))`, org, batch, to, from, nullableID(step))
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return pgx.ErrNoRows
	}
	return nil
}

// 回查始终保留 uncertain，绝不重新进入付费的 waiting_external。
func (q *Queries) RecheckCreative(ctx context.Context, org, batch uuid.UUID) error {
	tag, err := q.db.Exec(ctx, `UPDATE app.steps SET result=result||'{"scheduled":true,"attempts":6}'::jsonb,
 run_after=now(),updated_at=now(),row_version=row_version+1
 WHERE org_id=$1 AND batch_id=$2 AND state='uncertain' AND kind='generate' AND step_key LIKE 'studio:%'
 AND result ? 'cipher' AND NOT (result @> '{"scheduled":true}')`, org, batch)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return pgx.ErrNoRows
	}
	return nil
}

type CreativeProbe struct {
	Cipher    []byte `json:"cipher,omitempty"`
	RequestID string `json:"request_id,omitempty"`
	Scheduled bool   `json:"scheduled"`
	Attempts  int    `json:"attempts"`
}

type CreativeWork struct {
	Probe                    *CreativeProbe
	Org, Member, Batch, Step uuid.UUID
	Input                    CreativeInput
	Settings                 json.RawMessage
	Epoch                    int64
}

// SaveExtractionAnalysis 保存一次抠图前置分析，无论成功还是失败都保留记录，
// 便于任务中心解释失败原因以及后续重试时定位问题。
func (q *Queries) SaveExtractionAnalysis(ctx context.Context, org, source, asset uuid.UUID, productID, layout, status string, analysis []byte, reason, model, promptVersion string, width, height int) error {
	if layout == "" {
		layout = "unknown"
	}
	if status == "" {
		status = "failed"
	}
	_, err := q.db.Exec(ctx, `
INSERT INTO app.extraction_analyses
 (id,org_id,source_id,asset_id,product_id,layout,status,analysis,reason,model,prompt_version,width_px,height_px)
VALUES ($1,$2,$3,$4,$5,$6,$7,NULLIF($8::text,'')::jsonb,NULLIF($9::text,''),$10,$11,NULLIF($12::int,0),NULLIF($13::int,0))`,
		uuid.New(), org, source, asset, productID, layout, status, string(analysis), reason, model, promptVersion, width, height)
	return err
}

// 执行上限为 18 分钟。超时通常意味着进程被中断，不能假设供应商未扣费。
func (q *Queries) ExpirePaidCreative(ctx context.Context, org uuid.UUID) (uuid.UUID, error) {
	var batch uuid.UUID
	err := q.db.QueryRow(ctx, `WITH stale AS (
 SELECT s.id FROM app.steps s JOIN app.batches b ON b.org_id=s.org_id AND b.id=s.batch_id
 WHERE s.org_id=$1 AND s.kind='generate' AND s.step_key LIKE 'studio:%'
 AND s.state='running' AND s.updated_at<now()-interval '25 minutes'
 ORDER BY s.updated_at FOR UPDATE OF s SKIP LOCKED LIMIT 1)
 UPDATE app.steps s SET state='uncertain',last_error='执行中断，请核对算舟生成结果和扣费，禁止自动重发',
 updated_at=now(),row_version=row_version+1 FROM stale WHERE s.id=stale.id RETURNING s.batch_id`, org).Scan(&batch)
	return batch, err
}

func (q *Queries) TakeCreative(ctx context.Context, org uuid.UUID) (CreativeWork, error) {
	w := CreativeWork{Org: org}
	// 真实生图任务超时后进入待核对，避免在无法确认供应商结果时自动重发。
	err := q.db.QueryRow(ctx, `WITH next AS (
 SELECT s.id,b.selection,b.created_by FROM app.steps s JOIN app.batches b ON b.org_id=s.org_id AND b.id=s.batch_id
 WHERE s.org_id=$1 AND s.kind='generate' AND s.step_key LIKE 'studio:%'
 AND ((s.state='waiting_external' AND s.result IS NULL)
 OR (s.state='uncertain' AND s.result ? 'cipher' AND s.result @> '{"scheduled":true}' AND s.run_after<=now()))
 ORDER BY (s.state='uncertain') DESC,s.created_at,s.id FOR UPDATE OF s SKIP LOCKED LIMIT 1)
 UPDATE app.steps s SET state='running',updated_at=now(),row_version=s.row_version+1,progress=5,
 result=s.result-'scheduled'::text
	 FROM next WHERE s.id=next.id AND s.org_id=$1 RETURNING s.batch_id,s.id,s.input,s.row_version,next.selection,next.created_by,s.result`, org).Scan(&w.Batch, &w.Step, &w.Input, &w.Epoch, &w.Settings, &w.Member, &w.Probe)
	return w, err
}
func (q *Queries) CheckpointCreative(ctx context.Context, w CreativeWork, probe CreativeProbe) error {
	tag, err := q.db.Exec(ctx, `UPDATE app.steps SET result=$4 WHERE org_id=$1 AND id=$2 AND row_version=$3 AND state='running'`, w.Org, w.Step, w.Epoch, probe)
	if err != nil {
		return err
	}
	if tag.RowsAffected() != 1 {
		return pgx.ErrNoRows
	}
	return nil
}
func (q *Queries) FinishCreative(ctx context.Context, w CreativeWork, out *CreativeResult, state, reason string) error {
	var result interface{} = out
	delay := 0
	if out == nil && w.Probe != nil {
		result = w.Probe
		if w.Probe.Scheduled {
			delay = min(60, 5<<min(w.Probe.Attempts, 4))
		}
	}
	tag, err := q.db.Exec(ctx, `UPDATE app.steps SET state=$4,result=$5,last_error=nullif($6,''),progress=CASE WHEN $4='succeeded' THEN 100 ELSE 0 END,
 run_after=now()+make_interval(secs=>$7::int),updated_at=now(),row_version=row_version+1 WHERE org_id=$1 AND id=$2 AND row_version=$3 AND state='running'`, w.Org, w.Step, w.Epoch, state, result, reason, delay)
	if err != nil {
		return err
	}
	if tag.RowsAffected() != 1 {
		return pgx.ErrNoRows
	}
	return nil
}

func (q *Queries) SaveCreativeAsset(ctx context.Context, org, id uuid.UUID, bucket, key string, sha []byte, size, width, height int, alpha bool) error {
	_, err := q.db.Exec(ctx, `INSERT INTO app.assets(id,org_id,kind,bucket,object_key,sha256,mime_type,size_bytes,width_px,height_px,has_alpha,state,verified_at)
 VALUES($1,$2,'print_art',$3,$4,$5,'image/png',$6,$7,$8,$9,'ready',now())`, id, org, bucket, key, sha, size, width, height, alpha)
	return err
}

// 锁住候选后再入库，重复点击或多人同时操作不会创建第二份版本。
func (q *Queries) AdoptCreative(ctx context.Context, org, member, batch, step uuid.UUID) (uuid.UUID, error) {
	var in CreativeInput
	var out CreativeResult
	err := q.db.QueryRow(ctx, `SELECT input,result FROM app.steps WHERE org_id=$1 AND batch_id=$2 AND id=$3 AND state='succeeded' AND kind='generate' AND step_key LIKE 'studio:%' FOR UPDATE`, org, batch, step).Scan(&in, &out)
	if err != nil {
		return uuid.Nil, err
	}
	if out.Version != nil {
		return *out.Version, nil
	}
	if len(out.Faces) == 0 || (in.Mode == "pair" && len(out.Faces) != 2) {
		return uuid.Nil, errors.New("候选不完整")
	}
	var extracted bool
	if err = q.db.QueryRow(ctx, `SELECT selection->>'mode'='extract' FROM app.batches WHERE org_id=$1 AND id=$2`, org, batch).Scan(&extracted); err != nil {
		return uuid.Nil, err
	}
	// 采纳创建独立来源。父版本仅用于追溯，关联组用于同套选择，生产位置由模板决定。
	source := uuid.New()
	metadata := []byte(`{"origin":"studio"}`)
	if extracted {
		metadata = []byte(`{"origin":"ai_extraction"}`)
	} else {
		metadata = []byte(`{"origin":"studio","placement_mode":"template_region"}`)
	}
	_, err = q.db.Exec(ctx, `INSERT INTO app.source_items(id,org_id,channel,source_key,batch_id,route,captured_at,metadata,category) VALUES($1,$2,'upload',$3,$4,'generate',now(),$5::jsonb,'print')`, source, org, "studio:"+step.String(), batch, metadata)
	if err != nil {
		return uuid.Nil, err
	}
	in.Source = &source
	version, design := uuid.New(), uuid.New()
	label := "AI 创作 · "
	designOrigin := "generated"
	if extracted {
		label = "AI 抠图 · "
		designOrigin = "extracted"
	}
	_, err = q.db.Exec(ctx, `INSERT INTO app.designs(id,org_id,source_id,origin,label) VALUES($1,$2,$3,$4,$5)`, design, org, *in.Source, designOrigin, label+in.Label)
	if err != nil {
		return uuid.Nil, err
	}
	_, err = q.db.Exec(ctx, `INSERT INTO app.design_versions(id,org_id,design_id,version_no,face_mode,state,created_by) VALUES($1,$2,$3,1,$4,'draft',$5)`, version, org, design, in.Mode, member)
	if err != nil {
		return uuid.Nil, err
	}
	for _, f := range out.Faces {
		reference := f.Reference
		quality := map[string]interface{}{"batch_id": batch, "slot": in.Slot}
		if !extracted && in.Version != nil {
			quality["parent_version_id"] = in.Version.String()
		}
		if in.PairGroupID != nil && *in.PairGroupID != uuid.Nil {
			quality["pair_group_id"] = in.PairGroupID.String()
			quality["variant_no"] = in.Slot
		}
		if !extracted {
			reference = nil
		}
		faceID := uuid.New()
		_, err = q.db.Exec(ctx, `INSERT INTO app.design_faces(id,org_id,design_version_id,side,art_asset_id,reference_image_id,placement,quality)
		VALUES($1,$2,$3,$4,$5,$6,NULL,$7)`, faceID, org, version, f.Side, f.Asset, reference, quality)
		if err != nil {
			return uuid.Nil, err
		}
		part := DefaultPart(f.Side)
		var position json.RawMessage
		if f.Region != nil && PartSide(f.Region.Part) != "" {
			part = f.Region.Part
			position = f.Region.Position
		}
		gid := in.PairGroupID
		if !extracted && gid != nil && in.VariantNo == 0 {
			// 部署前已排队的旧任务仍带有源组 ID，按其批次和槽位匹配历史回填规则。
			var legacy uuid.UUID
			if err = q.db.QueryRow(ctx, `SELECT md5($1::text||':'||$2::text||':'||$3::text)::uuid`, batch.String(), gid.String(), strconv.Itoa(in.Slot)).Scan(&legacy); err != nil {
				return uuid.Nil, err
			}
			gid = &legacy
		}
		if _, err = q.db.Exec(ctx, `INSERT INTO app.print_regions(org_id,face_id,part,link_group,position) VALUES($1,$2,$3,$4,NULLIF($5::jsonb,'null'::jsonb))`, org, faceID, part, gid, position); err != nil {
			return uuid.Nil, err
		}
	}
	_, err = q.db.Exec(ctx, `UPDATE app.steps SET result=jsonb_set(result,'{version_id}',to_jsonb($3::uuid)),updated_at=now(),row_version=row_version+1 WHERE org_id=$1 AND id=$2`, org, step, version)
	return version, err
}

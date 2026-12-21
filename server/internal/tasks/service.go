// Package tasks 提供本地执行器的任务领取、租约续期和结果归还。
package tasks

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"tapams/server/internal/db"
	"tapams/server/internal/identity"
)

var (
	ErrInput        = errors.New("任务参数无效")
	ErrNoTask       = errors.New("当前没有可领取任务")
	ErrConflict     = errors.New("任务代次或租约不匹配")
	ErrLeaseExpired = errors.New("任务租约已过期")
)

const defaultLease = 60 * time.Second

type Service struct{ lease time.Duration }

func New() *Service { return &Service{lease: defaultLease} }

func NewWithLease(lease time.Duration) *Service {
	if lease <= 0 {
		lease = defaultLease
	}
	return &Service{lease: lease}
}

type ClaimRequest struct {
	AvailableCapabilities []string `json:"available_capabilities"`
}

type Assignment struct {
	StepID     uuid.UUID       `json:"step_id"`
	BatchID    uuid.UUID       `json:"batch_id"`
	AttemptID  uuid.UUID       `json:"attempt_id"`
	Generation int64           `json:"generation"`
	LeaseToken string          `json:"lease_token"`
	LeaseUntil time.Time       `json:"lease_until"`
	Capability string          `json:"capability"`
	Input      json.RawMessage `json:"input"`
}

type PermitRequest struct {
	AttemptID     uuid.UUID `json:"attempt_id"`
	Generation    int64     `json:"generation"`
	LeaseToken    string    `json:"lease_token"`
	PublicationID uuid.UUID `json:"publication_id"`
	ShopID        uuid.UUID `json:"shop_id"`
	PayloadHash   string    `json:"payload_hash"`
}

type Permit struct {
	CallID       uuid.UUID `json:"call_id"`
	OperationKey string    `json:"operation_key"`
	ValidUntil   time.Time `json:"valid_until"`
}

type Heartbeat struct {
	AttemptID  uuid.UUID `json:"attempt_id"`
	Generation int64     `json:"generation"`
	LeaseToken string    `json:"lease_token"`
	Progress   int32     `json:"progress"`
}

type LeaseRenewal struct {
	StepID     uuid.UUID `json:"step_id"`
	LeaseUntil time.Time `json:"lease_until"`
	Generation int64     `json:"generation"`
}

type OutputAsset struct {
	AssetID   uuid.UUID       `json:"asset_id"`
	OutputKey string          `json:"output_key"`
	Side      string          `json:"side,omitempty"`
	Placement json.RawMessage `json:"placement,omitempty"`
}

type WorkResult struct {
	AttemptID      uuid.UUID       `json:"attempt_id"`
	Generation     int64           `json:"generation"`
	LeaseToken     string          `json:"lease_token"`
	Outcome        string          `json:"outcome"`
	OutputAssets   []OutputAsset   `json:"output_assets,omitempty"`
	DetectedText   json.RawMessage `json:"detected_text,omitempty"`
	CallID         uuid.UUID       `json:"call_id,omitempty"`
	ProviderTaskID string          `json:"provider_task_id,omitempty"`
	PlatformItemID string          `json:"platform_item_id,omitempty"`
	ObservedStatus string          `json:"observed_status,omitempty"`
	ErrorCode      string          `json:"error_code,omitempty"`
	Reason         string          `json:"reason,omitempty"`
}

type Step struct {
	ID             uuid.UUID `json:"id"`
	BatchID        uuid.UUID `json:"batch_id"`
	Kind           string    `json:"kind"`
	Executor       string    `json:"executor"`
	State          string    `json:"state"`
	Generation     int64     `json:"generation"`
	Progress       int32     `json:"progress"`
	LastError      string    `json:"last_error,omitempty"`
	AllowedActions []string  `json:"allowed_actions"`
	RowVersion     int64     `json:"row_version"`
}

func (s *Service) Claim(ctx context.Context, sc *identity.Scope, req ClaimRequest, requestKey string) (Assignment, error) {
	if err := validateClaim(req, requestKey); err != nil {
		return Assignment{}, err
	}
	requestHash := hashJSON(req)
	org, device := sc.OrganizationID(), sc.Account().Device
	_, err := sc.Queries().ReserveTaskClaim(ctx, db.ReserveTaskClaimParams{
		ID: uuidParam(uuid.New()), OrgID: uuidParam(org), RequestKey: strings.TrimSpace(requestKey), RequestHash: requestHash, DeviceID: uuidParam(device),
	})
	if errors.Is(err, pgx.ErrNoRows) {
		claim, getErr := sc.Queries().GetTaskClaim(ctx, db.GetTaskClaimParams{OrgID: uuidParam(org), RequestKey: strings.TrimSpace(requestKey)})
		if getErr != nil {
			return Assignment{}, getErr
		}
		if !equal(claim.RequestHash, requestHash) || uuid.UUID(claim.DeviceID.Bytes) != device {
			return Assignment{}, ErrConflict
		}
		if !claim.AttemptID.Valid {
			return Assignment{}, ErrNoTask
		}
		return s.reissue(ctx, sc, uuid.UUID(claim.AttemptID.Bytes))
	}
	if err != nil {
		return Assignment{}, err
	}
	step, err := sc.Queries().FindClaimableStep(ctx, db.FindClaimableStepParams{OrgID: uuidParam(org), BoundDeviceID: uuidParam(device), Capabilities: req.AvailableCapabilities})
	if errors.Is(err, pgx.ErrNoRows) {
		_ = sc.Queries().DeleteTaskClaim(ctx, db.DeleteTaskClaimParams{OrgID: uuidParam(org), RequestKey: strings.TrimSpace(requestKey)})
		return Assignment{}, ErrNoTask
	}
	if err != nil {
		return Assignment{}, err
	}
	leaseToken, err := newToken()
	if err != nil {
		return Assignment{}, err
	}
	leaseUntil := time.Now().UTC().Add(s.lease)
	marked, err := sc.Queries().MarkStepClaimed(ctx, db.MarkStepClaimedParams{OrgID: uuidParam(org), ID: step.ID, BoundDeviceID: uuidParam(device), RowVersion: step.RowVersion})
	if err != nil {
		return Assignment{}, err
	}
	attemptNo, err := sc.Queries().NextTaskAttemptNo(ctx, db.NextTaskAttemptNoParams{OrgID: uuidParam(org), StepID: step.ID})
	if err != nil {
		return Assignment{}, err
	}
	attemptID := uuid.New()
	if _, err = sc.Queries().InsertTaskAttempt(ctx, db.InsertTaskAttemptParams{
		ID: uuidParam(attemptID), OrgID: uuidParam(org), StepID: step.ID, AttemptNo: int64(attemptNo),
		DeviceID: uuidParam(device), LeaseDigest: digest(leaseToken), LeaseUntil: pgtype.Timestamptz{Time: leaseUntil, Valid: true},
	}); err != nil {
		return Assignment{}, err
	}
	if err = sc.Queries().BindTaskClaimAttempt(ctx, db.BindTaskClaimAttemptParams{OrgID: uuidParam(org), RequestKey: strings.TrimSpace(requestKey), AttemptID: uuidParam(attemptID)}); err != nil {
		return Assignment{}, err
	}
	if _, err = sc.Queries().RefreshBatch(ctx, db.RefreshBatchParams{OrgID: uuidParam(org), ID: marked.BatchID}); err != nil {
		return Assignment{}, err
	}
	if err := sc.Audit(ctx, "task.claim", "step", marked.ID.Bytes, nil); err != nil {
		return Assignment{}, err
	}
	return Assignment{StepID: uuid.UUID(marked.ID.Bytes), BatchID: uuid.UUID(marked.BatchID.Bytes), AttemptID: attemptID, Generation: marked.Generation, LeaseToken: leaseToken, LeaseUntil: leaseUntil, Capability: marked.RequiredCapability.String, Input: workInput(marked.Input)}, nil
}

func (s *Service) AuthorizeSubmission(ctx context.Context, sc *identity.Scope, stepID uuid.UUID, requestKey string, req PermitRequest) (Permit, error) {
	if stepID == uuid.Nil || strings.TrimSpace(requestKey) == "" || len(strings.TrimSpace(requestKey)) < 8 || len(strings.TrimSpace(requestKey)) > 128 {
		return Permit{}, ErrInput
	}
	if req.AttemptID == uuid.Nil || req.Generation < 1 || strings.TrimSpace(req.LeaseToken) == "" || req.PublicationID == uuid.Nil || req.ShopID == uuid.Nil {
		return Permit{}, ErrInput
	}
	payloadHash, err := hex.DecodeString(req.PayloadHash)
	if err != nil || len(payloadHash) != sha256.Size || hex.EncodeToString(payloadHash) != req.PayloadHash {
		return Permit{}, ErrInput
	}
	org, device := sc.OrganizationID(), sc.Account().Device
	capability, err := sc.Queries().GetTaskCapability(ctx, db.GetTaskCapabilityParams{OrgID: uuidParam(org), ID: uuidParam(stepID)})
	if errors.Is(err, pgx.ErrNoRows) || !capability.Valid || capability.String != "browser_submit" {
		return Permit{}, ErrConflict
	}
	pub, err := sc.Queries().GetSubmissionPublication(ctx, db.GetSubmissionPublicationParams{
		OrgID: uuidParam(org), PublicationID: uuidParam(req.PublicationID), ShopID: uuidParam(req.ShopID), StepID: uuidParam(stepID), DeviceID: uuidParam(device), PayloadHash: req.PayloadHash,
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return Permit{}, ErrConflict
	} else if err != nil {
		return Permit{}, err
	}
	attempt, err := sc.Queries().GetTaskAttemptByID(ctx, db.GetTaskAttemptByIDParams{OrgID: uuidParam(org), ID: uuidParam(req.AttemptID)})
	if errors.Is(err, pgx.ErrNoRows) || uuid.UUID(attempt.StepID.Bytes) != stepID || uuid.UUID(attempt.DeviceID.Bytes) != device {
		return Permit{}, ErrConflict
	}
	if err != nil {
		return Permit{}, err
	}
	if attempt.StepState != "running" || attempt.Generation != req.Generation || attempt.State != "running" || !attempt.LeaseUntil.Valid || !attempt.LeaseUntil.Time.After(time.Now().UTC()) || !equal(attempt.LeaseDigest, digest(req.LeaseToken)) {
		if attempt.LeaseUntil.Valid && !attempt.LeaseUntil.Time.After(time.Now().UTC()) {
			return Permit{}, ErrLeaseExpired
		}
		return Permit{}, ErrConflict
	}
	requestHash := hashJSON(req)
	existing, getErr := sc.Queries().GetSubmissionPermitByRequest(ctx, db.GetSubmissionPermitByRequestParams{OrgID: uuidParam(org), RequestKey: requestKey})
	if getErr == nil {
		if !equal(existing.RequestHash, requestHash) || existing.DeviceID.Bytes != device || existing.StepID.Bytes != stepID || existing.ConsumedAt.Valid || pub.State != "submitting" {
			return Permit{}, ErrConflict
		}
		if !existing.ValidUntil.Time.After(time.Now()) {
			return Permit{}, ErrLeaseExpired
		}
		return Permit{CallID: existing.ID.Bytes, OperationKey: existing.OperationKey, ValidUntil: existing.ValidUntil.Time.UTC()}, nil
	}
	if !errors.Is(getErr, pgx.ErrNoRows) {
		return Permit{}, getErr
	}
	if pub.State != "queued" {
		return Permit{}, ErrConflict
	}
	permitID := uuid.New()
	validUntil := time.Now().UTC().Add(30 * time.Second)
	if attempt.LeaseUntil.Time.Before(validUntil) {
		validUntil = attempt.LeaseUntil.Time.UTC()
	}
	operationKey := "browser-submit:" + permitID.String()
	row, err := sc.Queries().InsertSubmissionPermit(ctx, db.InsertSubmissionPermitParams{
		ID: uuidParam(permitID), OrgID: uuidParam(org), StepID: uuidParam(stepID), StepAttemptID: uuidParam(req.AttemptID), DeviceID: uuidParam(device),
		PublicationID: uuidParam(req.PublicationID), ShopID: uuidParam(req.ShopID), RequestKey: strings.TrimSpace(requestKey), RequestHash: requestHash,
		PayloadHash: payloadHash, OperationKey: operationKey, ValidUntil: pgtype.Timestamptz{Time: validUntil, Valid: true},
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return Permit{}, ErrConflict
	}
	if err != nil {
		return Permit{}, err
	}
	n, err := sc.Queries().BeginBrowserCall(ctx, db.BeginBrowserCallParams{
		OrgID: uuidParam(org), PublicationID: uuidParam(req.PublicationID), Snapshot: pub.Input, PayloadHash: payloadHash, MemberID: uuidParam(sc.Account().Member), CallID: row.ID, AttemptID: uuidParam(req.AttemptID), IntegrationID: pub.IntegrationID, OperationKey: operationKey})
	if err != nil {
		return Permit{}, err
	}
	if n != 1 {
		return Permit{}, ErrConflict
	}
	if err = sc.Audit(ctx, "authorizeSubmission", "external_call", permitID, nil); err != nil {
		return Permit{}, err
	}
	return Permit{CallID: uuid.UUID(row.ID.Bytes), OperationKey: row.OperationKey, ValidUntil: row.ValidUntil.Time.UTC()}, nil
}

func (s *Service) Renew(ctx context.Context, sc *identity.Scope, stepID uuid.UUID, beat Heartbeat) (LeaseRenewal, error) {
	if stepID == uuid.Nil || beat.AttemptID == uuid.Nil || beat.Generation < 1 || strings.TrimSpace(beat.LeaseToken) == "" || beat.Progress < 0 || beat.Progress > 100 {
		return LeaseRenewal{}, ErrInput
	}
	org, device := sc.OrganizationID(), sc.Account().Device
	attempt, err := sc.Queries().GetTaskAttemptByID(ctx, db.GetTaskAttemptByIDParams{OrgID: uuidParam(org), ID: uuidParam(beat.AttemptID)})
	if errors.Is(err, pgx.ErrNoRows) || uuid.UUID(attempt.StepID.Bytes) != stepID {
		return LeaseRenewal{}, ErrConflict
	}
	if err != nil {
		return LeaseRenewal{}, err
	}
	if attempt.Generation != beat.Generation || uuid.UUID(attempt.DeviceID.Bytes) != device {
		return LeaseRenewal{}, ErrConflict
	}
	if attempt.State == "expired" {
		return LeaseRenewal{}, ErrLeaseExpired
	}
	if err = checkExecutor(ctx, sc, stepID); err != nil {
		return LeaseRenewal{}, err
	}
	leaseUntil := time.Now().UTC().Add(s.lease)
	renewed, err := sc.Queries().RenewTaskLease(ctx, db.RenewTaskLeaseParams{OrgID: uuidParam(org), ID: uuidParam(beat.AttemptID), StepID: uuidParam(stepID), DeviceID: uuidParam(device), LeaseDigest: digest(beat.LeaseToken), LeaseUntil: pgtype.Timestamptz{Time: leaseUntil, Valid: true}})
	if errors.Is(err, pgx.ErrNoRows) {
		if attempt.LeaseUntil.Valid && !attempt.LeaseUntil.Time.After(time.Now()) {
			_ = sc.Queries().ExpireTaskAttempt(ctx, db.ExpireTaskAttemptParams{OrgID: uuidParam(org), ID: uuidParam(beat.AttemptID)})
			return LeaseRenewal{}, ErrLeaseExpired
		}
		return LeaseRenewal{}, ErrConflict
	}
	if err != nil {
		return LeaseRenewal{}, err
	}
	if err := sc.Queries().UpdateTaskProgress(ctx, db.UpdateTaskProgressParams{OrgID: uuidParam(org), ID: uuidParam(stepID), Progress: beat.Progress, Generation: beat.Generation}); err != nil {
		return LeaseRenewal{}, err
	}
	return LeaseRenewal{StepID: uuid.UUID(renewed.StepID.Bytes), LeaseUntil: leaseUntil, Generation: beat.Generation}, nil
}

func (s *Service) Return(ctx context.Context, sc *identity.Scope, stepID uuid.UUID, result WorkResult) (Step, error) {
	if err := validateResult(stepID, result); err != nil {
		return Step{}, err
	}
	org, device := sc.OrganizationID(), sc.Account().Device
	payload := resultPayload(result)
	encoded, _ := json.Marshal(payload)
	resultHash := sha256.Sum256(encoded)
	attempt, err := sc.Queries().GetTaskAttemptByID(ctx, db.GetTaskAttemptByIDParams{OrgID: uuidParam(org), ID: uuidParam(result.AttemptID)})
	if errors.Is(err, pgx.ErrNoRows) || uuid.UUID(attempt.StepID.Bytes) != stepID {
		return Step{}, ErrConflict
	}
	if err != nil {
		return Step{}, err
	}
	if !equal(attempt.LeaseDigest, digest(result.LeaseToken)) || attempt.Generation != result.Generation || uuid.UUID(attempt.DeviceID.Bytes) != device {
		return Step{}, ErrConflict
	}
	if attempt.State == "expired" {
		return Step{}, ErrLeaseExpired
	}
	if attempt.State != "running" {
		if attempt.StepState != "queued" && equal(attempt.ResultHash, resultHash[:]) {
			return s.getStep(ctx, sc, stepID)
		}
		return Step{}, ErrConflict
	}
	capability, err := sc.Queries().GetTaskCapability(ctx, db.GetTaskCapabilityParams{OrgID: uuidParam(org), ID: uuidParam(stepID)})
	if err != nil {
		return Step{}, err
	}
	if !attempt.LeaseUntil.Valid || !attempt.LeaseUntil.Time.After(time.Now()) {
		return Step{}, ErrLeaseExpired
	}
	attemptState, stepState, progress := resultStates(result.Outcome)
	if capability.Valid && capability.String == "browser_submit" {
		if result.CallID == uuid.Nil {
			return Step{}, ErrInput
		}
		if _, err := sc.Queries().ConsumeSubmissionPermit(ctx, db.ConsumeSubmissionPermitParams{OrgID: uuidParam(org), ID: uuidParam(result.CallID), StepAttemptID: uuidParam(result.AttemptID), DeviceID: uuidParam(device)}); errors.Is(err, pgx.ErrNoRows) {
			return Step{}, ErrConflict
		} else if err != nil {
			return Step{}, err
		}
		// 浏览器只提供证据，正式发布由逐店对账确认。
		pubState, callState := "uncertain", "uncertain"
		switch result.Outcome {
		case "succeeded":
			pubState, callState, stepState, progress = "accepted", "accepted", "waiting_external", 0
		case "failed":
			pubState, callState = "failed", "failed"
		default:
			stepState = "uncertain"
		}
		n, err := sc.Queries().RecordBrowserOutcome(ctx, db.RecordBrowserOutcomeParams{OrgID: uuidParam(org), AttemptID: uuidParam(result.AttemptID), NewState: pubState, CallState: callState, ProviderID: textParam(result.ProviderTaskID)})
		if err != nil {
			return Step{}, err
		}
		if n != 1 {
			return Step{}, ErrConflict
		}
	} else if result.CallID != uuid.Nil {
		return Step{}, ErrInput
	}
	if _, err := sc.Queries().FinishTaskAttempt(ctx, db.FinishTaskAttemptParams{OrgID: uuidParam(org), ID: uuidParam(result.AttemptID), StepID: uuidParam(stepID), DeviceID: uuidParam(device), State: attemptState, ResultHash: resultHash[:], ErrorCode: textParam(result.ErrorCode), LeaseDigest: digest(result.LeaseToken)}); errors.Is(err, pgx.ErrNoRows) {
		return Step{}, ErrConflict
	} else if err != nil {
		return Step{}, err
	}
	finished, err := sc.Queries().FinishTaskStep(ctx, db.FinishTaskStepParams{OrgID: uuidParam(org), ID: uuidParam(stepID), State: stepState, Result: encoded, LastError: textParam(result.Reason), Progress: progress, Generation: result.Generation})
	if errors.Is(err, pgx.ErrNoRows) {
		return Step{}, ErrConflict
	}
	if err != nil {
		return Step{}, err
	}
	if stepState == "succeeded" {
		if err = sc.Queries().ReleaseDependencies(ctx, db.ReleaseDependenciesParams{OrgID: uuidParam(org), BatchID: finished.BatchID, RequiresStepID: finished.ID}); err != nil {
			return Step{}, err
		}
	}
	if _, err = sc.Queries().RefreshBatch(ctx, db.RefreshBatchParams{OrgID: uuidParam(org), ID: finished.BatchID}); err != nil {
		return Step{}, err
	}
	if err := sc.Audit(ctx, "task.return", "step", stepID, nil); err != nil {
		return Step{}, err
	}
	return readStep(ctx, sc, finished.BatchID, finished.ID)
}

func (s *Service) reissue(ctx context.Context, sc *identity.Scope, attemptID uuid.UUID) (Assignment, error) {
	org, device := sc.OrganizationID(), sc.Account().Device
	attempt, err := sc.Queries().GetTaskAttemptByID(ctx, db.GetTaskAttemptByIDParams{OrgID: uuidParam(org), ID: uuidParam(attemptID)})
	if err != nil {
		return Assignment{}, err
	}
	if attempt.State == "expired" || attempt.LeaseUntil.Valid && !attempt.LeaseUntil.Time.After(time.Now()) {
		return Assignment{}, ErrLeaseExpired
	}
	if err = checkExecutor(ctx, sc, attempt.StepID.Bytes); err != nil {
		return Assignment{}, err
	}
	if uuid.UUID(attempt.DeviceID.Bytes) != device || attempt.State != "running" || attempt.StepState != "running" {
		return Assignment{}, ErrConflict
	}
	token, err := newToken()
	if err != nil {
		return Assignment{}, err
	}
	until := time.Now().UTC().Add(s.lease)
	row, err := sc.Queries().RotateTaskLease(ctx, db.RotateTaskLeaseParams{OrgID: uuidParam(org), ID: uuidParam(attemptID), DeviceID: uuidParam(device), LeaseDigest: digest(token), LeaseUntil: pgtype.Timestamptz{Time: until, Valid: true}})
	if errors.Is(err, pgx.ErrNoRows) {
		return Assignment{}, ErrConflict
	}
	if err != nil {
		return Assignment{}, err
	}
	assignment, err := sc.Queries().GetTaskAssignment(ctx, db.GetTaskAssignmentParams{OrgID: uuidParam(org), ID: row.StepID, ID_2: uuidParam(attemptID)})
	if err != nil {
		return Assignment{}, err
	}
	return assignmentFromRow(assignment, token), nil
}

func (s *Service) getStep(ctx context.Context, sc *identity.Scope, id uuid.UUID) (Step, error) {
	row, err := sc.Queries().GetTaskStep(ctx, db.GetTaskStepParams{OrgID: uuidParam(sc.OrganizationID()), ID: uuidParam(id)})
	if err != nil {
		return Step{}, err
	}
	return readStep(ctx, sc, row.BatchID, row.ID)
}

func validateClaim(req ClaimRequest, requestKey string) error {
	if len(req.AvailableCapabilities) == 0 || len(req.AvailableCapabilities) > 5 || len(strings.TrimSpace(requestKey)) < 8 || len(strings.TrimSpace(requestKey)) > 128 {
		return ErrInput
	}
	seen := map[string]bool{}
	for _, capability := range req.AvailableCapabilities {
		if capability != "browser_read" && capability != "browser_submit" && capability != "extract" && capability != "compose" && capability != "recognize_text" || seen[capability] {
			return ErrInput
		}
		seen[capability] = true
	}
	return nil
}

func validateResult(stepID uuid.UUID, result WorkResult) error {
	if stepID == uuid.Nil || result.AttemptID == uuid.Nil || result.Generation < 1 || strings.TrimSpace(result.LeaseToken) == "" {
		return ErrInput
	}
	if result.Outcome != "succeeded" && result.Outcome != "failed" && result.Outcome != "waiting_human" && result.Outcome != "uncertain" {
		return ErrInput
	}
	seen := map[string]bool{}
	for _, item := range result.OutputAssets {
		if item.AssetID == uuid.Nil || strings.TrimSpace(item.OutputKey) == "" || seen[item.OutputKey] {
			return ErrInput
		}
		seen[item.OutputKey] = true
	}
	return nil
}

func resultStates(outcome string) (string, string, int32) {
	switch outcome {
	case "succeeded":
		return "succeeded", "succeeded", 100
	case "waiting_human":
		return "uncertain", "waiting_human", 0
	case "uncertain":
		return "uncertain", "uncertain", 0
	default:
		return "failed", "failed", 0
	}
}

func resultPayload(result WorkResult) any {
	return struct {
		Outcome        string          `json:"outcome"`
		OutputAssets   []OutputAsset   `json:"output_assets,omitempty"`
		DetectedText   json.RawMessage `json:"detected_text,omitempty"`
		CallID         uuid.UUID       `json:"call_id,omitempty"`
		ProviderTaskID string          `json:"provider_task_id,omitempty"`
		PlatformItemID string          `json:"platform_item_id,omitempty"`
		ObservedStatus string          `json:"observed_status,omitempty"`
		ErrorCode      string          `json:"error_code,omitempty"`
		Reason         string          `json:"reason,omitempty"`
	}{result.Outcome, result.OutputAssets, result.DetectedText, result.CallID, result.ProviderTaskID, result.PlatformItemID, result.ObservedStatus, result.ErrorCode, result.Reason}
}

// 只透传契约内的任务输入，内部调度字段不能成为桌面指令。
func workInput(raw []byte) json.RawMessage {
	var input map[string]json.RawMessage
	_ = json.Unmarshal(raw, &input)
	out := map[string]json.RawMessage{"asset_ids": json.RawMessage("[]")}
	for _, k := range []string{"asset_ids", "product_id", "shop_id", "publication_id", "source_id", "design_version_id", "source_url", "face_mode", "policy_id", "binding_key", "template_version_id", "render_slots", "form_values", "payload_hash"} {
		if v, ok := input[k]; ok {
			out[k] = v
		}
	}
	data, _ := json.Marshal(out)
	return data
}

func assignmentFromRow(row db.GetTaskAssignmentRow, token string) Assignment {
	return Assignment{StepID: uuid.UUID(row.StepID.Bytes), BatchID: uuid.UUID(row.BatchID.Bytes), AttemptID: uuid.UUID(row.AttemptID.Bytes), Generation: row.Generation, LeaseToken: token, LeaseUntil: row.LeaseUntil.Time.UTC(), Capability: row.RequiredCapability.String, Input: workInput(row.Input)}
}

func checkExecutor(ctx context.Context, sc *identity.Scope, id uuid.UUID) error {
	ok, err := sc.Queries().CheckExecutor(ctx, db.CheckExecutorParams{OrgID: uuidParam(sc.OrganizationID()), StepID: uuidParam(id), DeviceID: uuidParam(sc.Account().Device)})
	if err != nil {
		return err
	}
	if !ok {
		return ErrConflict
	}
	return nil
}

func uuidParam(id uuid.UUID) pgtype.UUID { return pgtype.UUID{Bytes: id, Valid: id != uuid.Nil} }
func textParam(value string) pgtype.Text {
	return pgtype.Text{String: value, Valid: strings.TrimSpace(value) != ""}
}
func digest(value string) []byte { sum := sha256.Sum256([]byte(value)); return sum[:] }
func hashJSON(value any) []byte {
	raw, _ := json.Marshal(value)
	sum := sha256.Sum256(raw)
	return sum[:]
}
func equal(a, b []byte) bool { return len(a) == len(b) && string(a) == string(b) }
func newToken() (string, error) {
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(raw), nil
}

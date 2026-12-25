// Package compliance 负责印花检查策略、人工终审和唯一印花编号。
package compliance

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"strings"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"tapams/server/internal/db"
	"tapams/server/internal/identity"
)

var (
	ErrInvalid  = errors.New("合规参数无效")
	ErrMissing  = errors.New("合规记录不存在")
	ErrConflict = errors.New("合规状态冲突")
	ErrBlocked  = errors.New("检查未通过，不能人工批准")
)

type Service struct{}

func New() *Service { return &Service{} }

// maxPrintAssetBytes 是印花成品单个 PNG 资产的合规检查上限（10 MiB）。
const maxPrintAssetBytes int64 = 10 * 1024 * 1024

type Policy struct {
	ID             uuid.UUID `json:"id"`
	VersionNo      int32     `json:"version_no"`
	CheckEnabled   bool      `json:"check_enabled"`
	IPEnabled      bool      `json:"ip_enabled"`
	IPConfigured   bool      `json:"ip_configured"`
	RuleSetVersion int32     `json:"rule_set_version"`
}

type PolicyInput struct {
	CheckEnabled bool `json:"check_enabled"`
	IPEnabled    bool `json:"ip_enabled"`
}

type ReviewInput struct {
	Decision   string `json:"decision"`
	Reason     string `json:"reason"`
	RequestKey string `json:"request_key"`
}

type ReviewResult struct {
	VersionID       uuid.UUID         `json:"version_id"`
	Decision        string            `json:"decision"`
	Reason          string            `json:"reason,omitempty"`
	PrintCode       string            `json:"print_code,omitempty"`
	Policy          Policy            `json:"policy"`
	InspectionState map[string]string `json:"inspection_state"`
}

type assetFact struct {
	MimeType  *string  `json:"mime_type"`
	SizeBytes *int64   `json:"size_bytes"`
	WidthPx   *int32   `json:"width_px"`
	HeightPx  *int32   `json:"height_px"`
	DPIX      *float64 `json:"dpi_x"`
	DPIY      *float64 `json:"dpi_y"`
	HasAlpha  *bool    `json:"has_alpha"`
}

func (s *Service) GetPolicy(ctx context.Context, sc *identity.Scope) (Policy, error) {
	org := pgtype.UUID{Bytes: sc.OrganizationID(), Valid: true}
	row, err := sc.Queries().GetLatestInspectionPolicy(ctx, org)
	if errors.Is(err, pgx.ErrNoRows) {
		return s.createPolicy(ctx, sc, PolicyInput{CheckEnabled: true, IPEnabled: false})
	}
	if err != nil {
		return Policy{}, err
	}
	return s.policyOutput(ctx, sc, row), nil
}

func (s *Service) SavePolicy(ctx context.Context, sc *identity.Scope, in PolicyInput) (Policy, error) {
	return s.createPolicy(ctx, sc, in)
}

func (s *Service) createPolicy(ctx context.Context, sc *identity.Scope, in PolicyInput) (Policy, error) {
	org := pgtype.UUID{Bytes: sc.OrganizationID(), Valid: true}
	latest, err := sc.Queries().GetLatestInspectionPolicy(ctx, org)
	version := int32(1)
	if err == nil {
		version = latest.VersionNo + 1
	} else if !errors.Is(err, pgx.ErrNoRows) {
		return Policy{}, err
	}
	row, err := sc.Queries().CreateInspectionPolicy(ctx, db.AppInspectionPolicy{
		ID: pgtype.UUID{Bytes: uuid.New(), Valid: true}, OrgID: org, VersionNo: version,
		CheckEnabled: in.CheckEnabled, IpEnabled: in.IPEnabled, RuleSetVersion: 1,
		Scope: []byte(`{"target":"print_art"}`), CreatedBy: pgtype.UUID{Bytes: sc.Account().Member, Valid: true},
	})
	if err != nil {
		return Policy{}, err
	}
	if err := sc.Audit(ctx, "compliance.policy.update", "inspection_policy", uuid.UUID(row.ID.Bytes), nil); err != nil {
		return Policy{}, err
	}
	return s.policyOutput(ctx, sc, row), nil
}

func (s *Service) Review(ctx context.Context, sc *identity.Scope, versionID uuid.UUID, in ReviewInput) (ReviewResult, error) {
	if versionID == uuid.Nil || (in.Decision != "approve" && in.Decision != "reject") || in.Decision == "reject" && strings.TrimSpace(in.Reason) == "" {
		return ReviewResult{}, ErrInvalid
	}
	requestKey := strings.TrimSpace(in.RequestKey)
	if requestKey == "" {
		requestKey = "p10:" + versionID.String() + ":" + in.Decision
	}
	if len(requestKey) > 160 {
		return ReviewResult{}, ErrInvalid
	}
	org := pgtype.UUID{Bytes: sc.OrganizationID(), Valid: true}
	if existing, err := sc.Queries().GetReviewByRequestKey(ctx, org, requestKey); err == nil {
		return s.resultFromSummary(versionID, existing), nil
	} else if !errors.Is(err, pgx.ErrNoRows) {
		return ReviewResult{}, err
	}
	if existing, err := sc.Queries().GetDesignComplianceSummary(ctx, org, pgtype.UUID{Bytes: versionID, Valid: true}); err == nil && existing.Decision != "" {
		return ReviewResult{}, ErrConflict
	}
	state, err := sc.Queries().GetDesignVersionState(ctx, org, pgtype.UUID{Bytes: versionID, Valid: true})
	if errors.Is(err, pgx.ErrNoRows) {
		return ReviewResult{}, ErrMissing
	}
	if err != nil {
		return ReviewResult{}, err
	}
	if state != "draft" && state != "in_review" {
		return ReviewResult{}, ErrConflict
	}
	policy, err := s.GetPolicy(ctx, sc)
	if err != nil {
		return ReviewResult{}, err
	}
	facts, err := sc.Queries().GetDesignFaceFacts(ctx, org, pgtype.UUID{Bytes: versionID, Valid: true})
	if err != nil {
		return ReviewResult{}, err
	}
	if in.Decision == "approve" {
		var flags []struct {
			Simulation bool `json:"simulation"`
		}
		if json.Unmarshal(facts.Quality, &flags) != nil {
			return ReviewResult{}, ErrBlocked
		}
		for _, flag := range flags {
			if flag.Simulation {
				return ReviewResult{}, ErrBlocked
			}
		}
	}
	batchID, stepID := uuid.New(), uuid.New()
	input := json.RawMessage(fmt.Sprintf(`{"design_version_id":%q,"decision":%q}`, versionID.String(), in.Decision))
	hash := sha256.Sum256([]byte(requestKey))
	if err := sc.Queries().CreateInspectionBatchStep(ctx, org, pgtype.UUID{Bytes: sc.Account().Member, Valid: true}, pgtype.UUID{Bytes: batchID, Valid: true}, pgtype.UUID{Bytes: stepID, Valid: true}, requestKey, hash[:], input); err != nil {
		return ReviewResult{}, err
	}
	inspectionStates := map[string]string{}
	createInspection := func(kind, state string, evidence any) error {
		data, _ := json.Marshal(evidence)
		inspectionStates[kind] = state
		return sc.Queries().CreateInspection(ctx, pgtype.UUID{Bytes: uuid.New(), Valid: true}, org, pgtype.UUID{Bytes: versionID, Valid: true}, pgtype.UUID{Bytes: policy.ID, Valid: true}, pgtype.UUID{Bytes: stepID, Valid: true}, "whole", kind, state, data)
	}
	if !policy.CheckEnabled {
		for _, kind := range []string{"quality", "text", "professional_ip"} {
			if err := createInspection(kind, "skipped", map[string]any{"status": "disabled", "reason": "本次已关闭印花检查"}); err != nil {
				return ReviewResult{}, err
			}
		}
	} else {
		qualityState := "clear"
		qualityEvidence := map[string]any{"engine": "local_asset_rule_v1", "face_count": facts.Count, "assets_ready": facts.AssetsReady}
		if facts.Count < 1 || facts.Count > 2 || !facts.AssetsReady {
			qualityState = "flagged"
			qualityEvidence["reason"] = "正背面印花资产不完整或未完成核验"
		}
		var assetFacts []assetFact
		if len(facts.Assets) > 0 {
			if err := json.Unmarshal(facts.Assets, &assetFacts); err != nil {
				return ReviewResult{}, err
			}
		}
		checks := make([]map[string]any, 0, len(assetFacts))
		for _, asset := range assetFacts {
			check := map[string]any{"format": "unknown", "size": "unknown", "dimensions": "unknown", "alpha": "unknown", "dpi": "unknown"}
			if asset.MimeType != nil {
				if *asset.MimeType == "image/png" {
					check["format"] = "clear"
				} else {
					check["format"] = "flagged"
					qualityState = "flagged"
				}
			}
			if asset.SizeBytes != nil {
				if *asset.SizeBytes > maxPrintAssetBytes || *asset.SizeBytes <= 0 {
					check["size"] = "flagged"
					qualityState = "flagged"
				} else {
					check["size"] = "clear"
				}
			}
			if asset.WidthPx != nil && asset.HeightPx != nil {
				if *asset.WidthPx <= 0 || *asset.HeightPx <= 0 {
					check["dimensions"] = "flagged"
					qualityState = "flagged"
				} else {
					check["dimensions"] = "clear"
				}
			}
			if asset.HasAlpha != nil {
				if *asset.HasAlpha {
					check["alpha"] = "clear"
				} else {
					check["alpha"] = "flagged"
					qualityState = "flagged"
				}
			}
			if asset.DPIX != nil && asset.DPIY != nil {
				if *asset.DPIX < 72 || *asset.DPIX > 150 || *asset.DPIY < 72 || *asset.DPIY > 150 {
					check["dpi"] = "flagged"
					qualityState = "flagged"
				} else {
					check["dpi"] = "clear"
				}
			}
			checks = append(checks, check)
		}
		qualityEvidence["checks"] = checks
		if err := createInspection("quality", qualityState, qualityEvidence); err != nil {
			return ReviewResult{}, err
		}
		if err := createInspection("text", "skipped", map[string]any{"status": "not_configured", "reason": "本期未接入 OCR，需人工核对文字与敏感词"}); err != nil {
			return ReviewResult{}, err
		}
		ipState := "skipped"
		ipEvidence := map[string]any{"status": "disabled", "reason": "本次未开启专业 IP 检测"}
		if policy.IPEnabled {
			ipState = "error"
			ipEvidence = map[string]any{"status": "provider_not_configured", "reason": "未配置可用的第三方 IP 检测服务"}
		}
		if err := createInspection("professional_ip", ipState, ipEvidence); err != nil {
			return ReviewResult{}, err
		}
	}
	if in.Decision == "approve" {
		for _, state := range inspectionStates {
			if state == "flagged" || state == "error" {
				return ReviewResult{}, ErrBlocked
			}
		}
	}
	reviewID := uuid.New()
	snapshot, _ := json.Marshal(map[string]any{"policy": policy, "inspection_state": inspectionStates, "batch_id": batchID.String()})
	if err := sc.Queries().CreateReview(ctx, pgtype.UUID{Bytes: reviewID, Valid: true}, org, pgtype.UUID{Bytes: versionID, Valid: true}, pgtype.UUID{Bytes: sc.Account().Member, Valid: true}, in.Decision, strings.TrimSpace(in.Reason), string(snapshot), requestKey); err != nil {
		return ReviewResult{}, err
	}
	if err := sc.Queries().SetDesignVersionState(ctx, org, pgtype.UUID{Bytes: versionID, Valid: true}, map[string]string{"approve": "approved", "reject": "rejected"}[in.Decision]); err != nil {
		return ReviewResult{}, err
	}
	result := ReviewResult{VersionID: versionID, Decision: in.Decision, Reason: strings.TrimSpace(in.Reason), Policy: policy, InspectionState: inspectionStates}
	if in.Decision == "approve" {
		sequence, err := sc.Queries().EnsurePrintSequence(ctx, org)
		if err != nil {
			return ReviewResult{}, err
		}
		if !sequence.Enabled {
			return ReviewResult{}, ErrConflict
		}
		value, ok := new(big.Int).SetString(sequence.NextValue, 10)
		if !ok {
			return ReviewResult{}, ErrConflict
		}
		code := value.String()
		if len(code) < 6 {
			code = strings.Repeat("0", 6-len(code)) + code
		}
		if len(code) < int(sequence.MinWidth) {
			code = strings.Repeat("0", int(sequence.MinWidth)-len(code)) + code
		}
		if err := sc.Queries().CreatePrintCode(ctx, pgtype.UUID{Bytes: uuid.New(), Valid: true}, org, code, pgtype.UUID{Bytes: versionID, Valid: true}, pgtype.UUID{Bytes: reviewID, Valid: true}, sequence.ID); err != nil {
			return ReviewResult{}, err
		}
		if err := sc.Queries().AdvancePrintSequence(ctx, org, sequence.ID); err != nil {
			return ReviewResult{}, err
		}
		result.PrintCode = code
	}
	completion, _ := json.Marshal(map[string]any{"decision": in.Decision, "inspection_state": inspectionStates})
	if err := sc.Queries().CompleteInspectionBatch(ctx, org, pgtype.UUID{Bytes: batchID, Valid: true}, pgtype.UUID{Bytes: stepID, Valid: true}, completion); err != nil {
		return ReviewResult{}, err
	}
	if err := sc.Audit(ctx, "design."+in.Decision, "design_version", versionID, snapshot); err != nil {
		return ReviewResult{}, err
	}
	return result, nil
}

func (s *Service) policyOutput(ctx context.Context, sc *identity.Scope, row db.AppInspectionPolicy) Policy {
	configured := false
	if row.IpIntegrationID.Valid {
		configured = true
	}
	_ = ctx
	_ = sc
	return Policy{ID: uuid.UUID(row.ID.Bytes), VersionNo: row.VersionNo, CheckEnabled: row.CheckEnabled, IPEnabled: row.IpEnabled, IPConfigured: configured, RuleSetVersion: row.RuleSetVersion}
}

func (s *Service) resultFromSummary(versionID uuid.UUID, summary db.ComplianceReviewSummary) ReviewResult {
	states := map[string]string{}
	_ = json.Unmarshal(summary.States, &states)
	return ReviewResult{VersionID: versionID, Decision: summary.Decision, Reason: summary.Reason, PrintCode: summary.Code, InspectionState: states}
}

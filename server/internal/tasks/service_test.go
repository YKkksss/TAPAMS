package tasks

import (
	"testing"

	"github.com/google/uuid"
)

func TestValidateClaim(t *testing.T) {
	base := ClaimRequest{AvailableCapabilities: []string{"compose"}}
	for _, tc := range []struct {
		name string
		key  string
		edit func(*ClaimRequest)
		ok   bool
	}{
		{name: "valid", key: "claim-0001", ok: true},
		{name: "empty capabilities", key: "claim-0001", edit: func(v *ClaimRequest) { v.AvailableCapabilities = nil }},
		{name: "duplicate capability", key: "claim-0001", edit: func(v *ClaimRequest) { v.AvailableCapabilities = []string{"compose", "compose"} }},
		{name: "unknown capability", key: "claim-0001", edit: func(v *ClaimRequest) { v.AvailableCapabilities = []string{"unknown"} }},
		{name: "short key", key: "short"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			value := base
			if tc.edit != nil {
				tc.edit(&value)
			}
			if (validateClaim(value, tc.key) == nil) != tc.ok {
				t.Fatalf("validateClaim() valid=%v, want=%v", validateClaim(value, tc.key) == nil, tc.ok)
			}
		})
	}
}

func TestValidateResult(t *testing.T) {
	valid := WorkResult{AttemptID: uuid.New(), Generation: 1, LeaseToken: "lease", Outcome: "succeeded"}
	if err := validateResult(uuid.New(), valid); err != nil {
		t.Fatal(err)
	}
	for _, outcome := range []string{"", "queued", "running"} {
		value := valid
		value.Outcome = outcome
		if err := validateResult(uuid.New(), value); err == nil {
			t.Fatalf("无效结果状态 %q 未被拒绝", outcome)
		}
	}
	value := valid
	value.OutputAssets = []OutputAsset{{AssetID: uuid.New(), OutputKey: "main"}, {AssetID: uuid.New(), OutputKey: "main"}}
	if err := validateResult(uuid.New(), value); err == nil {
		t.Fatal("重复 output_key 未被拒绝")
	}
}

func TestResultStates(t *testing.T) {
	for _, tc := range []struct {
		outcome, attempt, step string
		progress               int32
	}{
		{"succeeded", "succeeded", "succeeded", 100},
		{"failed", "failed", "failed", 0},
		{"waiting_human", "uncertain", "waiting_human", 0},
		{"uncertain", "uncertain", "uncertain", 0},
	} {
		attempt, step, progress := resultStates(tc.outcome)
		if attempt != tc.attempt || step != tc.step || progress != tc.progress {
			t.Fatalf("resultStates(%q) = %q/%q/%d", tc.outcome, attempt, step, progress)
		}
	}
}

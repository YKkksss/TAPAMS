// Package creative 管理创作批次、冻结的参考版本与成套候选。
package creative

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
	"strings"
	"tapams/server/internal/db"
	"tapams/server/internal/identity"
)

var Invalid = errors.New("创作参数或参考印花无效")

type Settings struct {
	Key         uuid.UUID   `json:"request_key"`
	Mode        string      `json:"mode"`
	Model       string      `json:"model"`
	Versions    []uuid.UUID `json:"versions"`
	Reference   []uuid.UUID `json:"reference"`
	Prompt      string      `json:"prompt"`
	Negative    string      `json:"negative"`
	Style       string      `json:"style"`
	Count       int         `json:"count"`
	Width       int         `json:"width"`
	Height      int         `json:"height"`
	Strength    int         `json:"strength"`
	Seed        int64       `json:"seed"`
	Transparent bool        `json:"transparent"`
}

func (s Settings) valid() bool {
	if s.Key == uuid.Nil || (s.Model != "simulation" && s.Model != "gpt-image-2" && s.Model != "gpt-image-2.5-sunburst") || s.Strength < 0 || s.Strength > 100 || s.Seed < 0 || s.Seed > 2147483647 || s.Count < 1 || s.Count > 10 || len(s.Prompt) > 6000 || len(s.Negative) > 3000 || len(s.Style) > 120 {
		return false
	}
	long := 1280
	if s.Model != "simulation" {
		long = 1536
	}
	if !(s.Width == 1024 && (s.Height == 1024 || s.Height == long) || s.Width == long && s.Height == 1024) {
		return false
	}
	n := len(s.Versions)
	if len(s.Reference) > 2 || (len(s.Reference) > 0 && n > 0) || n > 20 {
		return false
	}
	if len(s.Reference) > 0 {
		n = 1
	}
	switch s.Mode {
	case "free":
		return strings.TrimSpace(s.Prompt) != "" && n <= 1
	case "trial":
		return n == 1 && s.Count == 1
	case "variation":
		return n >= 1 && s.Count >= 5
	}
	return false
}
func pg(id uuid.UUID) pgtype.UUID { return pgtype.UUID{Bytes: id, Valid: true} }
func Refresh(ctx context.Context, q *db.Queries, org, batch uuid.UUID) error {
	if err := q.LockRuntime(ctx, org.String()); err != nil {
		return err
	}
	_, err := q.RefreshBatch(ctx, db.RefreshBatchParams{OrgID: pg(org), ID: pg(batch)})
	return err
}
func Create(ctx context.Context, sc *identity.Scope, s Settings) (uuid.UUID, error) {
	if !s.valid() {
		return uuid.Nil, Invalid
	}
	org, q := sc.OrganizationID(), sc.Queries()
	var inputs []db.CreativeInput
	seen := map[uuid.UUID]bool{}
	for _, id := range s.Versions {
		if seen[id] {
			return uuid.Nil, Invalid
		}
		seen[id] = true
		r, err := q.CreativeReference(ctx, org, id)
		if err != nil || !complete(r.Mode, r.Faces) {
			return uuid.Nil, Invalid
		}
		inputs = append(inputs, r)
	}
	if len(inputs) == 0 {
		ref := db.CreativeInput{Label: "自由创作", Mode: "front", Faces: []db.CreativeFace{}}
		for i, id := range s.Reference {
			a, err := q.GetAsset(ctx, db.GetAssetParams{OrgID: pg(org), ID: pg(id)})
			if err != nil || a.State != "ready" || a.Kind != "print_art" || seen[id] {
				return uuid.Nil, Invalid
			}
			seen[id] = true
			ref.Label = "创作参考"
			if i == 1 {
				ref.Mode = "pair"
			}
			ref.Faces = append(ref.Faces, db.CreativeFace{Side: []string{"front", "back"}[i], Asset: id})
		}
		inputs = append(inputs, ref)
	}
	var slots []db.CreativeInput
	for _, r := range inputs {
		for i := 1; i <= s.Count; i++ {
			r.Slot = i
			slots = append(slots, r)
		}
	}
	raw, err := json.Marshal(s)
	if err != nil {
		return uuid.Nil, err
	}
	digest := sha256.Sum256(raw)
	id := uuid.New()
	saved, err := q.CreateCreative(ctx, org, sc.Account().Member, id, "studio:"+s.Key.String(), digest[:], raw, slots)
	if err != nil || saved != id {
		return saved, err
	}
	info, _ := json.Marshal(map[string]string{"model": s.Model})
	return id, sc.Audit(ctx, "generation.create", "batch", id, info)
}
func complete(mode string, faces []db.CreativeFace) bool {
	if mode == "pair" {
		return len(faces) == 2 && ((faces[0].Side == "front" && faces[1].Side == "back") || (faces[1].Side == "front" && faces[0].Side == "back"))
	}
	return len(faces) == 1 && faces[0].Side == mode && (mode == "front" || mode == "back")
}

package designs

import (
	"context"
	"encoding/json"
	"errors"
	"sort"
	"strings"
	"unicode"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"tapams/server/internal/compliance"
	"tapams/server/internal/db"
	"tapams/server/internal/identity"
)

// PartInput 区分底图的目标部位与实际选用的原印花面。
type PartInput struct {
	Part       string    `json:"part"`
	Side       string    `json:"side"`
	Version    uuid.UUID `json:"version_id"`
	SourceSide string    `json:"source_side"`
}

type savedPart struct {
	PartInput
	Asset uuid.UUID `json:"art_asset_id"`
	Code  string    `json:"print_code"`
}

func orderedParts(in PairInput) ([]PartInput, error) {
	if !in.Confirm || in.Front != uuid.Nil || in.Back != uuid.Nil || len(in.Parts) == 0 || len(in.Parts) > 32 {
		return nil, ErrInvalid
	}
	parts := append([]PartInput(nil), in.Parts...)
	seen := map[string]bool{}
	for _, p := range parts {
		if p.Version == uuid.Nil || (p.Side != "front" && p.Side != "back") || (p.SourceSide != "front" && p.SourceSide != "back") ||
			seen[p.Part] || p.Part == "" || strings.TrimSpace(p.Part) != p.Part || len([]rune(p.Part)) > 24 || strings.IndexFunc(p.Part, unicode.IsControl) >= 0 {
			return nil, ErrInvalid
		}
		seen[p.Part] = true
	}
	// 固定锁顺序，避免点击顺序影响编号或并发加锁。
	sort.Slice(parts, func(i, j int) bool {
		a, b := parts[i], parts[j]
		if a.SourceSide != b.SourceSide {
			return a.SourceSide == "front"
		}
		if a.Version != b.Version {
			return a.Version.String() < b.Version.String()
		}
		return a.Part < b.Part
	})
	return parts, nil
}

func (s *Service) confirmParts(ctx context.Context, sc *identity.Scope, checks *compliance.Service, in PairInput) (PairResult, error) {
	parts, err := orderedParts(in)
	if err != nil {
		return PairResult{}, err
	}
	if checks == nil {
		return PairResult{}, ErrConflict
	}
	id := func(v uuid.UUID) pgtype.UUID { return pgtype.UUID{Bytes: v, Valid: true} }
	org, q := id(sc.OrganizationID()), sc.Queries()
	versions := map[string]db.PairSource{}
	representatives := map[string]db.PairSource{}
	snapshot := make([]savedPart, 0, len(parts))
	for _, p := range parts {
		key := p.Version.String() + p.SourceSide
		src, ok := versions[key]
		if !ok {
			src, err = q.LockPartSource(ctx, org, id(p.Version), p.SourceSide)
			if errors.Is(err, pgx.ErrNoRows) {
				return PairResult{}, ErrConflict
			}
			if err != nil {
				return PairResult{}, err
			}
			versions[key] = src
		}
		snapshot = append(snapshot, savedPart{p, uuid.UUID(src.AssetID.Bytes), src.Code})
		if _, ok := representatives[p.Side]; !ok || src.Origin == "generated" {
			representatives[p.Side] = src
		}
	}
	// 沿用正背面记录，每面附上全部部位的冻结清单。编号、图片一律以服务端核验结果为准。
	var sources []db.PairSource
	var sides []string
	for _, side := range []string{"front", "back"} {
		src, ok := representatives[side]
		if !ok {
			continue
		}
		src.Quality, err = json.Marshal(map[string][]savedPart{"print_parts": snapshot})
		if err != nil {
			return PairResult{}, err
		}
		sides = append(sides, side)
		sources = append(sources, src)
	}
	data, err := json.Marshal(parts)
	if err != nil {
		return PairResult{}, err
	}
	designID := id(uuid.NewSHA1(sc.OrganizationID(), append([]byte("design-parts:"), data...)))
	return s.saveCombination(ctx, sc, checks, in, designID, sources, sides, "部位组合 · "+snapshot[0].Part+" "+snapshot[0].Code)
}

package designs

import (
	"context"
	"encoding/json"
	"errors"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"tapams/server/internal/compliance"
	"tapams/server/internal/db"
	"tapams/server/internal/identity"
)

type PairInput struct {
	Front   uuid.UUID `json:"front_version_id"`
	Back    uuid.UUID `json:"back_version_id"`
	Confirm bool      `json:"confirm"`
}

type PairResult struct {
	VersionID uuid.UUID `json:"version_id"`
	PrintCode string    `json:"print_code"`
}

// 配对仅引用冻结的原印面。人工确认、双面检查与发号使用同一授权事务。
func (s *Service) Pair(ctx context.Context, sc *identity.Scope, checks *compliance.Service, in PairInput) (PairResult, error) {
	if !in.Confirm || in.Front == uuid.Nil || in.Back == uuid.Nil || in.Front == in.Back {
		return PairResult{}, ErrInvalid
	}
	if checks == nil {
		return PairResult{}, ErrConflict
	}
	id := func(v uuid.UUID) pgtype.UUID { return pgtype.UUID{Bytes: v, Valid: true} }
	org, q := id(sc.OrganizationID()), sc.Queries()
	sides := []string{"front", "back"}
	var sources [2]db.PairSource
	for i, v := range []uuid.UUID{in.Front, in.Back} {
		src, err := q.LockPairSource(ctx, org, id(v), sides[i])
		if errors.Is(err, pgx.ErrNoRows) {
			return PairResult{}, ErrConflict
		}
		if err != nil {
			return PairResult{}, err
		}
		sources[i] = src
	}
	designID := id(uuid.NewSHA1(sc.OrganizationID(), []byte("design-pair:"+in.Front.String()+":"+in.Back.String())))
	existing, code, err := q.FindActivePair(ctx, org, designID)
	if err == nil {
		if code == "" {
			return PairResult{}, ErrConflict
		}
		return PairResult{VersionID: uuid.UUID(existing.Bytes), PrintCode: code}, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return PairResult{}, err
	}
	origin := sources[0].Origin
	if sources[1].Origin == "generated" {
		origin = "generated"
	}
	label := "正面 " + sources[0].Code + " · 背面 " + sources[1].Code
	_, err = q.CreateDesign(ctx, db.CreateDesignParams{ID: designID, OrgID: org, SourceID: sources[0].SourceID,
		Origin: origin, Label: pgtype.Text{String: label, Valid: true}})
	if err != nil {
		return PairResult{}, err
	}
	version := uuid.New()
	_, err = q.CreateDesignVersion(ctx, db.CreateDesignVersionParams{ID: id(version), OrgID: org,
		DesignID: designID, VersionNo: 1, FaceMode: "pair", CreatedBy: id(sc.Account().Member)})
	if err != nil {
		return PairResult{}, err
	}
	for i, src := range sources {
		_, err = q.CreateDesignFace(ctx, db.CreateDesignFaceParams{ID: id(uuid.New()), OrgID: org,
			DesignVersionID: id(version), Side: sides[i], ArtAssetID: src.AssetID,
			ReferenceImageID: src.ReferenceID, Placement: src.Placement, Quality: src.Quality})
		if err != nil {
			return PairResult{}, err
		}
	}
	evidence, _ := json.Marshal(in)
	if err := sc.Audit(ctx, "design.pair", "design_version", version, evidence); err != nil {
		return PairResult{}, err
	}
	review, err := checks.Review(ctx, sc, version, compliance.ReviewInput{Decision: "approve", Reason: "确认双面组合：" + label})
	if err != nil {
		return PairResult{}, err
	}
	if review.Decision != "approve" || review.PrintCode == "" {
		return PairResult{}, ErrConflict
	}
	return PairResult{VersionID: version, PrintCode: review.PrintCode}, nil
}

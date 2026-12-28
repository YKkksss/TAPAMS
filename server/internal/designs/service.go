// Package designs 负责本地提取结果进入印花库后的持久化与人工审核。
package designs

import (
	"context"
	"encoding/json"
	"errors"
	"strconv"
	"strings"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"tapams/server/internal/assets"
	"tapams/server/internal/db"
	"tapams/server/internal/identity"
	"tapams/server/internal/storage"
)

var (
	ErrInvalid  = errors.New("印花参数无效")
	ErrMissing  = errors.New("印花记录不存在")
	ErrConflict = errors.New("印花状态冲突")
)

type Service struct{ store *storage.Store }

func New(store *storage.Store) *Service { return &Service{store: store} }

type FaceInput struct {
	Side              string          `json:"side"`
	ArtAssetID        uuid.UUID       `json:"art_asset_id"`
	ReferenceSourceID uuid.UUID       `json:"reference_source_id"`
	Placement         json.RawMessage `json:"placement"`
	Quality           json.RawMessage `json:"quality"`
}

type CreateInput struct {
	SourceID uuid.UUID   `json:"source_id"`
	FaceMode string      `json:"face_mode"`
	Label    string      `json:"label"`
	Faces    []FaceInput `json:"faces"`
}

type Face struct {
	Region           db.PrintRegion  `json:"region"`
	ArtAsset         *assets.Asset   `json:"art_asset,omitempty"`
	ID               uuid.UUID       `json:"id"`
	Side             string          `json:"side"`
	ArtAssetID       uuid.UUID       `json:"art_asset_id"`
	ReferenceImageID uuid.UUID       `json:"reference_image_id,omitempty"`
	Placement        json.RawMessage `json:"placement,omitempty"`
	Quality          json.RawMessage `json:"quality"`
	DownloadURL      string          `json:"download_url,omitempty"`
}

type Item struct {
	ID              uuid.UUID         `json:"id"`
	SourceID        uuid.UUID         `json:"source_id"`
	SourceIDs       []uuid.UUID       `json:"source_ids,omitempty"`
	Origin          string            `json:"origin"`
	ManualUpload    bool              `json:"manual_upload,omitempty"`
	Label           string            `json:"label,omitempty"`
	VersionID       uuid.UUID         `json:"version_id"`
	VersionNo       int32             `json:"version_no"`
	FaceMode        string            `json:"face_mode"`
	State           string            `json:"state"`
	CreatedAt       string            `json:"created_at"`
	Faces           []Face            `json:"faces"`
	PrintCode       string            `json:"print_code,omitempty"`
	ReviewDecision  string            `json:"review_decision,omitempty"`
	ReviewReason    string            `json:"review_reason,omitempty"`
	InspectionState map[string]string `json:"inspection_state,omitempty"`
}

// UpdateInput 是印花中心详情弹窗允许修改的资料。正反面成套印花仍保持 pair。
type RegionEdit struct {
	Box      []int     `json:"box,omitempty"`
	Face     uuid.UUID `json:"face_id"`
	Part     string    `json:"part"`
	Revision int64     `json:"revision"`
	Unlink   bool      `json:"unlink,omitempty"`
}
type UpdateInput struct {
	Regions  []RegionEdit `json:"regions,omitempty"`
	Label    string       `json:"label"`
	FaceMode string       `json:"face_mode"`
}

func (s *Service) Create(ctx context.Context, sc *identity.Scope, in CreateInput) (Item, error) {
	var out Item
	if in.SourceID == uuid.Nil || (in.FaceMode != "front" && in.FaceMode != "back" && in.FaceMode != "pair") || len(in.Faces) < 1 || len(in.Faces) > 2 {
		return out, ErrInvalid
	}
	if in.FaceMode == "pair" && len(in.Faces) != 2 || in.FaceMode != "pair" && len(in.Faces) != 1 {
		return out, ErrInvalid
	}
	seen := map[string]bool{}
	for _, face := range in.Faces {
		if (face.Side != "front" && face.Side != "back") || face.ArtAssetID == uuid.Nil || seen[face.Side] {
			return out, ErrInvalid
		}
		seen[face.Side] = true
	}
	if in.FaceMode == "pair" && (!seen["front"] || !seen["back"]) {
		return out, ErrInvalid
	}
	q, org := sc.Queries(), pgtype.UUID{Bytes: sc.OrganizationID(), Valid: true}
	category, categoryErr := q.GetSourceCategory(ctx, db.GetSourceCategoryParams{OrgID: org, ID: pgtype.UUID{Bytes: in.SourceID, Valid: true}})
	if errors.Is(categoryErr, pgx.ErrNoRows) {
		return out, ErrMissing
	}
	if categoryErr != nil {
		return out, categoryErr
	}
	if category != "garment" {
		return out, ErrInvalid
	}
	design, err := q.CreateDesign(ctx, db.CreateDesignParams{ID: pgtype.UUID{Bytes: uuid.New(), Valid: true}, OrgID: org, SourceID: pgtype.UUID{Bytes: in.SourceID, Valid: true}, Origin: "extracted", Label: pgtype.Text{String: strings.TrimSpace(in.Label), Valid: strings.TrimSpace(in.Label) != ""}})
	if err != nil {
		return out, err
	}
	version, err := q.CreateDesignVersion(ctx, db.CreateDesignVersionParams{ID: pgtype.UUID{Bytes: uuid.New(), Valid: true}, OrgID: org, DesignID: design.ID, VersionNo: 1, FaceMode: in.FaceMode, CreatedBy: pgtype.UUID{Bytes: sc.Account().Member, Valid: true}})
	if err != nil {
		return out, err
	}
	out = Item{ID: uuid.UUID(design.ID.Bytes), SourceID: in.SourceID, Origin: design.Origin, Label: design.Label.String, VersionID: uuid.UUID(version.ID.Bytes), VersionNo: version.VersionNo, FaceMode: version.FaceMode, State: "candidate", CreatedAt: version.CreatedAt.Time.Format("2006-01-02T15:04:05.000Z"), Faces: []Face{}}
	for _, input := range in.Faces {
		asset, assetErr := q.GetAsset(ctx, db.GetAssetParams{OrgID: org, ID: pgtype.UUID{Bytes: input.ArtAssetID, Valid: true}})
		if assetErr != nil || asset.State != "ready" || asset.Kind != "print_art" {
			return Item{}, ErrConflict
		}
		var reference pgtype.UUID
		if input.ReferenceSourceID != uuid.Nil {
			reference, err = findReference(ctx, q, org, input.ReferenceSourceID)
			if err != nil && !errors.Is(err, pgx.ErrNoRows) {
				return Item{}, err
			}
		}
		placement := input.Placement
		if len(placement) == 0 {
			placement = []byte("null")
		}
		quality := input.Quality
		if len(quality) == 0 {
			quality = []byte(`{"source":"local_cpu","status":"candidate"}`)
		}
		face, faceErr := q.CreateDesignFace(ctx, db.CreateDesignFaceParams{ID: pgtype.UUID{Bytes: uuid.New(), Valid: true}, OrgID: org, DesignVersionID: version.ID, Side: input.Side, ArtAssetID: asset.ID, ReferenceImageID: reference, Placement: placement, Quality: quality})
		if faceErr != nil {
			return Item{}, faceErr
		}
		out.Faces = append(out.Faces, Face{Region: db.PrintRegion{Part: db.DefaultPart(input.Side)}, ID: uuid.UUID(face.ID.Bytes), Side: face.Side, ArtAssetID: uuid.UUID(face.ArtAssetID.Bytes), ReferenceImageID: uuid.UUID(face.ReferenceImageID.Bytes), Placement: face.Placement, Quality: face.Quality})
	}
	if err := sc.Audit(ctx, "design.create", "design", out.ID, []byte(`{"origin":"extracted"}`)); err != nil {
		return Item{}, err
	}
	return out, nil
}

// findReference 返回来源素材的主图引用，避免桌面端需要知道 source_images 的内部 ID。
func findReference(ctx context.Context, q *db.Queries, org pgtype.UUID, source uuid.UUID) (pgtype.UUID, error) {
	return q.FindPrimarySourceImageID(ctx, db.FindPrimarySourceImageIDParams{OrgID: org, SourceID: pgtype.UUID{Bytes: source, Valid: true}})
}

func (s *Service) List(ctx context.Context, sc *identity.Scope, state string) ([]Item, error) {
	if state != "" && state != "candidate" && state != "approved" && state != "rejected" && state != "draft" {
		return nil, ErrInvalid
	}
	if state == "candidate" {
		state = "draft"
	}
	rows, err := sc.Queries().ListDesigns(ctx, db.ListDesignsParams{OrgID: pgtype.UUID{Bytes: sc.OrganizationID(), Valid: true}, Column2: state})
	if err != nil {
		return nil, err
	}
	items := make([]Item, 0)
	byVersion := map[uuid.UUID]int{}
	for _, row := range rows {
		id := uuid.UUID(row.VersionID.Bytes)
		idx, ok := byVersion[id]
		if !ok {
			idx = len(items)
			byVersion[id] = idx
			items = append(items, Item{ID: uuid.UUID(row.DesignID.Bytes), SourceID: uuid.UUID(row.SourceID.Bytes), SourceIDs: []uuid.UUID{uuid.UUID(row.SourceID.Bytes)}, Origin: row.Origin, Label: row.Label.String, VersionID: id, VersionNo: row.VersionNo, FaceMode: row.FaceMode, State: map[string]string{"draft": "candidate"}[row.State], CreatedAt: row.VersionCreatedAt.Time.Format("2006-01-02T15:04:05.000Z"), Faces: []Face{}})
			if items[idx].State == "" {
				items[idx].State = row.State
			}
		}
		if summary, e := sc.Queries().GetDesignComplianceSummary(ctx, pgtype.UUID{Bytes: sc.OrganizationID(), Valid: true}, row.VersionID); e == nil {
			items[idx].PrintCode = summary.Code
			items[idx].ReviewDecision = summary.Decision
			items[idx].ReviewReason = summary.Reason
			items[idx].InspectionState = map[string]string{}
			_ = json.Unmarshal(summary.States, &items[idx].InspectionState)
		}
		if row.FaceSourceID.Valid {
			faceSource := uuid.UUID(row.FaceSourceID.Bytes)
			found := false
			for _, source := range items[idx].SourceIDs {
				if source == faceSource {
					found = true
					break
				}
			}
			if !found {
				items[idx].SourceIDs = append(items[idx].SourceIDs, faceSource)
			}
		}
		url := ""
		var meta *assets.Asset
		if s.store != nil {
			if asset, e := sc.Queries().GetAssetObject(ctx, db.GetAssetObjectParams{OrgID: pgtype.UUID{Bytes: sc.OrganizationID(), Valid: true}, ID: row.ArtAssetID}); e == nil {
				info := assets.FromObjectRow(asset)
				meta = &info
				if asset.State == "ready" {
					url, _, _ = s.store.GetURL(ctx, asset.ObjectKey)
				}
			}
		}
		items[idx].Faces = append(items[idx].Faces, Face{ID: uuid.UUID(row.FaceID.Bytes), Side: row.Side, ArtAssetID: uuid.UUID(row.ArtAssetID.Bytes), ArtAsset: meta, ReferenceImageID: uuid.UUID(row.ReferenceImageID.Bytes), Placement: row.Placement, Quality: row.Quality, DownloadURL: url})
	}
	// 按组织批量读取，旧上传印面可在首次编辑时补充部位。
	var ids []uuid.UUID
	for _, item := range items {
		for _, face := range item.Faces {
			ids = append(ids, face.ID)
		}
	}
	regions, err := sc.Queries().PrintRegions(ctx, sc.OrganizationID(), ids)
	if err != nil {
		return nil, err
	}
	for _, item := range items {
		for i, f := range item.Faces {
			r, ok := regions[f.ID]
			if !ok {
				r.Part = db.DefaultPart(f.Side)
			}
			item.Faces[i].Region = r
		}
	}
	var extracted []uuid.UUID
	for _, item := range items {
		if item.Origin == "extracted" {
			extracted = append(extracted, item.SourceID)
		}
	}
	if len(extracted) > 0 {
		manual, err := sc.Queries().ManualDesignSources(ctx, sc.OrganizationID(), extracted)
		if err != nil {
			return nil, err
		}
		for i := range items {
			items[i].ManualUpload = manual[items[i].SourceID]
		}
	}
	return items, nil
}

func (s *Service) Review(ctx context.Context, sc *identity.Scope, versionID uuid.UUID, decision string) (Item, error) {
	state := map[string]string{"approve": "approved", "reject": "rejected"}[decision]
	if state == "" || versionID == uuid.Nil {
		return Item{}, ErrInvalid
	}
	row, err := sc.Queries().ReviewDesign(ctx, db.ReviewDesignParams{OrgID: pgtype.UUID{Bytes: sc.OrganizationID(), Valid: true}, ID: pgtype.UUID{Bytes: versionID, Valid: true}, State: state})
	if errors.Is(err, pgx.ErrNoRows) {
		return Item{}, ErrMissing
	}
	if err != nil {
		return Item{}, err
	}
	if err := sc.Audit(ctx, "design."+decision, "design_version", versionID, []byte(`{"decision":"`+decision+`"}`)); err != nil {
		return Item{}, err
	}
	return Item{VersionID: uuid.UUID(row.ID.Bytes), State: state}, nil
}

// Update 修改印花名称，并在候选稿阶段修正单面印花的正背面识别结果。
// 已审核或已冻结版本仍允许改名称，但禁止修改面别，避免影响已关联的发布稿。
func (s *Service) Update(ctx context.Context, sc *identity.Scope, versionID uuid.UUID, in UpdateInput) (Item, error) {
	var out Item
	label := strings.TrimSpace(in.Label)
	if versionID == uuid.Nil || label == "" || len([]rune(label)) > 255 ||
		(in.FaceMode != "front" && in.FaceMode != "back" && in.FaceMode != "pair") {
		return out, ErrInvalid
	}
	org := pgtype.UUID{Bytes: sc.OrganizationID(), Valid: true}
	state, err := sc.Queries().GetDesignEditState(ctx, org, pgtype.UUID{Bytes: versionID, Valid: true})
	if errors.Is(err, pgx.ErrNoRows) {
		return out, ErrMissing
	}
	if err != nil {
		return out, err
	}
	if state.State == "retired" {
		return out, ErrMissing
	}
	if state.FaceMode == "pair" || in.FaceMode == "pair" {
		if state.FaceMode != in.FaceMode || state.FaceCount != 2 {
			return out, ErrConflict
		}
	} else if state.FaceCount != 1 {
		return out, ErrConflict
	} else if (state.FaceMode != in.FaceMode || state.FaceSide != in.FaceMode) && (state.State != "draft" || state.Frozen) {
		return out, ErrConflict
	}
	if state.Label.String != label {
		if err := sc.Queries().UpdateDesignLabel(ctx, org, state.DesignID, label); err != nil {
			return out, err
		}
	}
	if state.FaceMode != in.FaceMode {
		if err := sc.Queries().UpdateDesignVersionFaceMode(ctx, org, state.VersionID, in.FaceMode); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return out, ErrConflict
			}
			return out, err
		}
	}
	if state.FaceMode != "pair" && state.FaceSide != in.FaceMode {
		if err := sc.Queries().UpdateDesignFaceSide(ctx, org, state.VersionID, in.FaceMode); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return out, ErrConflict
			}
			return out, err
		}
	}
	if len(in.Regions) > int(state.FaceCount) {
		return out, ErrInvalid
	}
	for _, r := range in.Regions {
		if r.Face == uuid.Nil || db.PartSide(r.Part) == "" || r.Revision < 0 || r.Box != nil && !db.ValidPrintBox(r.Box) {
			return out, ErrInvalid
		}
		if err = sc.Queries().EditPrintRegion(ctx, sc.OrganizationID(), versionID, r.Face, r.Part, r.Unlink, r.Revision, r.Box); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return out, ErrConflict
			}
			return out, err
		}
	}
	changes, _ := json.Marshal(in)
	if err := sc.Audit(ctx, "design.update", "design_version", versionID, changes); err != nil {
		return out, err
	}
	return Item{ID: uuid.UUID(state.DesignID.Bytes), VersionID: versionID, Label: label, FaceMode: in.FaceMode, State: state.State}, nil
}

// Retire 隐藏印花版本但保留审核、编号和发布历史，避免物理删除破坏外键关联。
func (s *Service) Retire(ctx context.Context, sc *identity.Scope, versionID uuid.UUID) error {
	if versionID == uuid.Nil {
		return ErrInvalid
	}
	row, err := sc.Queries().RetireDesignVersion(ctx, db.RetireDesignVersionParams{
		OrgID: pgtype.UUID{Bytes: sc.OrganizationID(), Valid: true},
		ID:    pgtype.UUID{Bytes: versionID, Valid: true},
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrMissing
	}
	if err != nil {
		return err
	}
	return sc.Audit(ctx, "design.retire", "design_version", versionID, []byte(`{"state":"retired","row_version":`+strconv.FormatInt(row.RowVersion, 10)+`}`))
}

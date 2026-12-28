package sourcing

import (
	"context"
	"errors"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"tapams/server/internal/creative"
	"tapams/server/internal/db"
	"tapams/server/internal/identity"
)

type ManualPage struct {
	Items []db.ManualSource `json:"items"`
	Total int               `json:"total"`
}

func ListManual(ctx context.Context, sc *identity.Scope, page, limit int) (ManualPage, error) {
	if page < 1 || page > 1000000 || limit < 1 || limit > 100 {
		return ManualPage{}, identity.ErrInput
	}
	rows, total, err := sc.Queries().ListManualSources(ctx, sc.OrganizationID(), (page-1)*limit, limit)
	return ManualPage{rows, total}, err
}

type ManualRequest struct {
	Items          []Ref `json:"items"`
	AllowDuplicate bool  `json:"allow_duplicate"`
}

type ManualResult struct {
	Changed int         `json:"changed"`
	IDs     []uuid.UUID `json:"ids,omitempty"`
}

func ChangeManual(ctx context.Context, sc *identity.Scope, op string, in ManualRequest) (ManualResult, error) {
	var out ManualResult
	if op != "addManual" && op != "removeManual" && op != "extractManual" || op == "extractManual" && len(in.Items) > 20 {
		return out, identity.ErrInput
	}
	if _, err := locked(ctx, sc, in.Items); err != nil {
		return out, err
	}
	for _, ref := range in.Items {
		asset, image, name, visible, err := sc.Queries().ManualSourceInfo(ctx, sc.OrganizationID(), ref.ID)
		if errors.Is(err, pgx.ErrNoRows) {
			return out, ErrMissing
		}
		if err != nil {
			return out, err
		}
		if op == "extractManual" {
			if !visible {
				return out, ErrMissing
			}
			job, err := creative.CreateExtractionPreparation(ctx, sc, ref.ID, image, asset, "manual:"+ref.ID.String(), name, in.AllowDuplicate)
			if err != nil {
				return out, err
			}
			out.IDs = append(out.IDs, job)
		} else {
			if (op == "addManual") == visible {
				continue
			}
			active, _, err := sc.Queries().CreativeExtractionStatus(ctx, sc.OrganizationID(), "manual:"+ref.ID.String())
			if err != nil {
				return out, err
			}
			if active {
				return out, creative.ErrExtractionInProgress
			}
			action := "source.manual_add"
			if op == "removeManual" {
				action = "source.manual_remove"
			}
			if err := sc.Audit(ctx, action, "source", ref.ID, []byte("{}")); err != nil {
				return out, err
			}
		}
		out.Changed++
	}
	return out, nil
}

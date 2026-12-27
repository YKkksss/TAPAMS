package db

import (
	"testing"

	"github.com/google/uuid"
)

func TestPublishCopiesOnlyForReferencedAssets(t *testing.T) {
	detail, chart, other := uuid.New(), uuid.New(), uuid.New()
	d := Draft{
		ProductDetail: &DraftProductDetail{AssetIDs: []uuid.UUID{detail}},
		SizeChart:     &DraftSizeChart{Asset: &chart},
		PublishCopies: map[uuid.UUID]uuid.UUID{detail: uuid.New(), chart: uuid.New()},
	}
	if !d.validCopyReferences() {
		t.Fatal("应允许公共图和尺码图副本")
	}
	for _, invalid := range []map[uuid.UUID]uuid.UUID{{other: uuid.New()}, {detail: detail}, {chart: uuid.Nil}} {
		d.PublishCopies = invalid
		if d.validCopyReferences() {
			t.Fatal("必须拒绝无关素材、自引用和空副本")
		}
	}
}

package httpapi

import (
	"testing"

	"github.com/google/uuid"
)

func TestPublishCopiesKeepPictureRoles(t *testing.T) {
	main, detail, chart := uuid.New(), uuid.New(), uuid.New()
	small, table := uuid.New(), uuid.New()
	p := singlePlan{main: []uuid.UUID{main}, detail: []uuid.UUID{detail}, chart: chart}
	if p.pictureSource(detail) != detail {
		t.Fatal("旧稿应原样转存")
	}
	p.publishCopies = map[uuid.UUID]uuid.UUID{detail: small, chart: table, main: uuid.New()}
	if p.pictureSource(main) != main || p.pictureSource(detail) != small || p.pictureSource(chart) != table {
		t.Fatal("仅详情和尺码原图应使用发布副本")
	}
	if p.pictures()[1] != detail || p.pictures()[2] != chart {
		t.Fatal("不应改变图文布局中的原图引用")
	}
}

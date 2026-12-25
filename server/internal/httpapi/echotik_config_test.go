package httpapi

import (
	"reflect"
	"testing"
)

func TestNormalizeEchoTikConfigRegionsAndSchedule(t *testing.T) {
	cfg := defaultEchoTikConfig()
	cfg.Regions = []string{"US", "TH", "US"}
	cfg.ScheduleIntervalMinutes = 0
	got, err := normalizeEchoTikConfig(cfg)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(got.Regions, []string{"US", "TH"}) {
		t.Fatalf("地区去重失败: %#v", got.Regions)
	}
	if got.ScheduleIntervalMinutes != 60 {
		t.Fatalf("默认定时分钟数错误: %d", got.ScheduleIntervalMinutes)
	}

	cfg.Regions = []string{"global", "US"}
	got, err = normalizeEchoTikConfig(cfg)
	if err != nil || !reflect.DeepEqual(got.Regions, []string{"global"}) {
		t.Fatalf("全球地区未正确收敛: %#v, %v", got.Regions, err)
	}

	cfg.Regions = []string{"XX"}
	if _, err := normalizeEchoTikConfig(cfg); err == nil {
		t.Fatal("未拒绝不支持的地区")
	}
	cfg.Regions = []string{"US"}
	cfg.ScheduleIntervalMinutes = 4
	if _, err := normalizeEchoTikConfig(cfg); err == nil {
		t.Fatal("未拒绝过短的定时采集间隔")
	}
}

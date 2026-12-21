package events

import "testing"

func TestParseLastEventID(t *testing.T) {
	for _, test := range []struct {
		value string
		want  int64
	}{
		{"", 0}, {"evt-15", 15}, {"15", 15},
	} {
		got, err := ParseLastEventID(test.value)
		if err != nil || got != test.want {
			t.Fatalf("解析事件 ID 失败: value=%q got=%d err=%v", test.value, got, err)
		}
	}
	if _, err := ParseLastEventID("evt-nope"); err == nil {
		t.Fatal("非法事件 ID 未被拒绝")
	}
}

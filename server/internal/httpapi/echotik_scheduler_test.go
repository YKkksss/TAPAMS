package httpapi

import (
	"testing"
	"time"
)

func TestEchoTikScheduleDue(t *testing.T) {
	now := time.Date(2026, 12, 25, 12, 0, 0, 0, time.UTC)
	interval := time.Hour
	tests := []struct {
		name   string
		last   time.Time
		active bool
		want   bool
	}{
		{name: "到期", last: now.Add(-time.Hour), want: true},
		{name: "未到期", last: now.Add(-59 * time.Minute), want: false},
		{name: "已有任务处理中", last: now.Add(-2 * time.Hour), active: true, want: false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := echoTikScheduleDue(now, tt.last, interval, tt.active); got != tt.want {
				t.Fatalf("echoTikScheduleDue() = %v, want %v", got, tt.want)
			}
		})
	}
}

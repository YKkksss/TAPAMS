package queue

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
)

func TestEnvelopeAndTaskID(t *testing.T) {
	eventID := uuid.New()
	payload, err := json.Marshal(Envelope{EventID: eventID.String(), Kind: "extract", Payload: json.RawMessage(`{"source":"test"}`)})
	if err != nil {
		t.Fatal(err)
	}
	var got Envelope
	if err := json.Unmarshal(payload, &got); err != nil {
		t.Fatal(err)
	}
	if got.EventID != eventID.String() || got.Kind != "extract" || string(got.Payload) != `{"source":"test"}` {
		t.Fatalf("信封内容不正确: %+v", got)
	}
	if gotID := taskID(pgtype.UUID{Bytes: eventID, Valid: true}); gotID != "outbox:"+eventID.String() {
		t.Fatalf("任务 ID 不稳定: %s", gotID)
	}
}

func TestRetryDelayIsBounded(t *testing.T) {
	if retryDelay(1) != 5*time.Second || retryDelay(2) != 10*time.Second || retryDelay(100) != 300*time.Second {
		t.Fatal("退避时间不符合边界")
	}
}

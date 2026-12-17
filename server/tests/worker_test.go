package tests

import (
	"os"
	"testing"
	"time"

	"github.com/hibiken/asynq"
)

// 仅在显式启用的本地集成测试中，向专用队列投递无业务副作用的任务。
func TestWorkerProbe(t *testing.T) {
	if os.Getenv("TAPAMS_TEST_WORKER") != "1" {
		t.Skip("未启用队列集成测试")
	}
	opts, err := asynq.ParseRedisURI(os.Getenv("REDIS_URL"))
	if err != nil {
		t.Fatal("无效的测试 Redis 配置")
	}
	client := asynq.NewClient(opts)
	defer client.Close()
	inspector := asynq.NewInspector(opts)
	defer inspector.Close()
	const queue = "tapams"
	job, err := client.Enqueue(asynq.NewTask("system:probe", nil), asynq.Queue(queue), asynq.MaxRetry(0), asynq.Retention(time.Minute))
	if err != nil {
		t.Fatal(err)
	}
	defer inspector.DeleteTask(queue, job.ID)
	deadline := time.Now().Add(15 * time.Second)
	for time.Now().Before(deadline) {
		info, err := inspector.GetTaskInfo(queue, job.ID)
		if err != nil {
			t.Fatal(err)
		}
		switch info.State {
		case asynq.TaskStateCompleted:
			return
		case asynq.TaskStateArchived:
			t.Fatal(info.LastErr)
		}
		time.Sleep(200 * time.Millisecond)
	}
	t.Fatal("Worker 未在 15 秒内完成探测")
}

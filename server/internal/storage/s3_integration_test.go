package storage

import (
	"context"
	"io"
	"net/http"
	"os"
	"strings"
	"testing"
	"time"
)

// 通过 STORAGE_INTEGRATION=1 显式开启，避免普通单元测试依赖 MinIO。
func TestMinIOPresignedObjectLifecycle(t *testing.T) {
	if os.Getenv("STORAGE_INTEGRATION") != "1" {
		t.Skip("未开启对象存储联调")
	}
	cfg, err := ConfigFromEnv()
	if err != nil { t.Fatal(err) }
	store, err := New(context.Background(), cfg)
	if err != nil { t.Fatal(err) }
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	if err := store.EnsureBucket(ctx); err != nil { t.Fatal(err) }
	key := "integration/" + time.Now().UTC().Format("20060102T150405.000000000Z")
	defer store.Delete(context.Background(), key)
	body := []byte("tapams-minio-integration")
	uploadURL, _, err := store.PutURL(ctx, key, "text/plain", int64(len(body)))
	if err != nil { t.Fatal(err) }
	req, err := http.NewRequestWithContext(ctx, http.MethodPut, uploadURL, strings.NewReader(string(body)))
	if err != nil { t.Fatal(err) }
	req.Header.Set("Content-Type", "text/plain")
	resp, err := http.DefaultClient.Do(req)
	if err != nil { t.Fatal(err) }
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 { t.Fatalf("上传状态码: %d", resp.StatusCode) }
	meta, err := store.Head(ctx, key)
	if err != nil { t.Fatal(err) }
	if meta.Size != int64(len(body)) { t.Fatalf("对象大小不一致: %d", meta.Size) }
	downloadURL, _, err := store.GetURL(ctx, key)
	if err != nil { t.Fatal(err) }
	download, err := http.Get(downloadURL)
	if err != nil { t.Fatal(err) }
	defer download.Body.Close()
	got, err := io.ReadAll(download.Body)
	if err != nil { t.Fatal(err) }
	if string(got) != string(body) { t.Fatalf("下载内容不一致") }
}

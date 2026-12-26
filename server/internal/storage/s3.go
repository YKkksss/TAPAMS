// Package storage 封装 S3 兼容对象存储。业务层只保存 bucket 和 object key。
package storage

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/config"
	"github.com/aws/aws-sdk-go-v2/credentials"
	"github.com/aws/aws-sdk-go-v2/service/s3"
)

type Config struct {
	Endpoint       string
	PublicEndpoint string
	Region         string
	Bucket         string
	AccessKey      string
	SecretKey      string
	ForcePathStyle bool
	AutoCreate     bool
	UploadTTL      time.Duration
	DownloadTTL    time.Duration
}

func ConfigFromEnv() (Config, error) {
	c := Config{
		Endpoint:       strings.TrimRight(os.Getenv("OBJECT_STORAGE_ENDPOINT"), "/"),
		PublicEndpoint: strings.TrimRight(os.Getenv("OBJECT_STORAGE_PUBLIC_ENDPOINT"), "/"),
		Region:         os.Getenv("OBJECT_STORAGE_REGION"),
		Bucket:         os.Getenv("OBJECT_STORAGE_BUCKET"),
		AccessKey:      os.Getenv("OBJECT_STORAGE_ACCESS_KEY"),
		SecretKey:      os.Getenv("OBJECT_STORAGE_SECRET_KEY"),
		ForcePathStyle: os.Getenv("OBJECT_STORAGE_FORCE_PATH_STYLE") == "true",
		AutoCreate:     os.Getenv("OBJECT_STORAGE_AUTO_CREATE_BUCKET") == "true",
		UploadTTL:      durationEnv("OBJECT_STORAGE_UPLOAD_TTL", 15*time.Minute),
		DownloadTTL:    durationEnv("OBJECT_STORAGE_DOWNLOAD_TTL", 10*time.Minute),
	}
	if c.Region == "" {
		c.Region = "us-east-1"
	}
	if c.PublicEndpoint == "" {
		c.PublicEndpoint = c.Endpoint
	}
	if c.Endpoint == "" || c.PublicEndpoint == "" || c.Bucket == "" || c.AccessKey == "" || c.SecretKey == "" {
		return Config{}, errors.New("对象存储配置不完整")
	}
	for _, endpoint := range []string{c.Endpoint, c.PublicEndpoint} {
		u, err := url.Parse(endpoint)
		if err != nil || u.Scheme == "" || u.Host == "" || u.User != nil {
			return Config{}, errors.New("对象存储地址无效")
		}
	}
	if c.UploadTTL <= 0 || c.DownloadTTL <= 0 {
		return Config{}, errors.New("对象存储签名地址有效期必须大于零")
	}
	return c, nil
}

func durationEnv(name string, fallback time.Duration) time.Duration {
	if raw := os.Getenv(name); raw != "" {
		if value, err := time.ParseDuration(raw); err == nil {
			return value
		}
	}
	return fallback
}

type Object struct {
	Size        int64
	ContentType string
}

type Store struct {
	bucket       string
	uploadTTL    time.Duration
	downloadTTL  time.Duration
	client       *s3.Client
	publicClient *s3.Client
	presign      *s3.PresignClient
}

func New(ctx context.Context, c Config) (*Store, error) {
	_ = ctx
	creds := credentials.NewStaticCredentialsProvider(c.AccessKey, c.SecretKey, "")
	makeClient := func(endpoint string) (*s3.Client, error) {
		cfg, err := config.LoadDefaultConfig(context.Background(),
			config.WithRegion(c.Region),
			config.WithCredentialsProvider(creds),
			config.WithBaseEndpoint(endpoint),
		)
		if err != nil {
			return nil, fmt.Errorf("初始化对象存储客户端: %w", err)
		}
		return s3.NewFromConfig(cfg, func(options *s3.Options) {
			// 雨云桶域名的证书在 Node/Electron 直传场景下会被重置，
			// 统一使用 API 端点的 path-style URL，既保留签名校验，也避免桶域名 TLS 兼容性问题。
			options.UsePathStyle = c.ForcePathStyle || isRainS3Endpoint(endpoint)
		}), nil
	}
	client, err := makeClient(c.Endpoint)
	if err != nil {
		return nil, err
	}
	publicClient, err := makeClient(c.PublicEndpoint)
	if err != nil {
		return nil, err
	}
	return &Store{
		bucket:       c.Bucket,
		uploadTTL:    c.UploadTTL,
		downloadTTL:  c.DownloadTTL,
		client:       client,
		publicClient: publicClient,
		presign:      s3.NewPresignClient(publicClient),
	}, nil
}

func isRainS3Endpoint(endpoint string) bool {
	u, err := url.Parse(endpoint)
	if err != nil {
		return false
	}
	host := strings.ToLower(u.Hostname())
	return host == "rains3.com" || strings.HasSuffix(host, ".rains3.com")
}

func (s *Store) Bucket() string { return s.bucket }

func (s *Store) EnsureBucket(ctx context.Context) error {
	_, err := s.client.HeadBucket(ctx, &s3.HeadBucketInput{Bucket: aws.String(s.bucket)})
	if err == nil {
		return nil
	}
	_, err = s.client.CreateBucket(ctx, &s3.CreateBucketInput{Bucket: aws.String(s.bucket)})
	return err
}

func (s *Store) Ready(ctx context.Context) error {
	return retry(ctx, func() error {
		_, err := s.client.HeadBucket(ctx, &s3.HeadBucketInput{Bucket: aws.String(s.bucket)})
		return err
	})
}

func (s *Store) PutURL(ctx context.Context, key, contentType string, size int64) (string, time.Time, error) {
	if key == "" || contentType == "" || size <= 0 {
		return "", time.Time{}, errors.New("对象上传参数无效")
	}
	result, err := s.presign.PresignPutObject(ctx, &s3.PutObjectInput{
		Bucket:        aws.String(s.bucket),
		Key:           aws.String(key),
		ContentType:   aws.String(contentType),
		ContentLength: aws.Int64(size),
	}, s3.WithPresignExpires(s.uploadTTL))
	if err != nil {
		return "", time.Time{}, err
	}
	return result.URL, time.Now().UTC().Add(s.uploadTTL), nil
}

func (s *Store) GetURL(ctx context.Context, key string) (string, time.Time, error) {
	if key == "" {
		return "", time.Time{}, errors.New("对象键为空")
	}
	result, err := s.presign.PresignGetObject(ctx, &s3.GetObjectInput{
		Bucket: aws.String(s.bucket),
		Key:    aws.String(key),
	}, s3.WithPresignExpires(s.downloadTTL))
	if err != nil {
		return "", time.Time{}, err
	}
	return result.URL, time.Now().UTC().Add(s.downloadTTL), nil
}

func (s *Store) Head(ctx context.Context, key string) (Object, error) {
	var object Object
	err := retry(ctx, func() error {
		result, err := s.client.HeadObject(ctx, &s3.HeadObjectInput{
			Bucket: aws.String(s.bucket),
			Key:    aws.String(key),
		})
		if err != nil {
			return err
		}
		object = Object{ContentType: aws.ToString(result.ContentType)}
		if result.ContentLength != nil {
			object.Size = *result.ContentLength
		}
		return nil
	})
	return object, err
}

func (s *Store) Open(ctx context.Context, key string) (*s3.GetObjectOutput, error) {
	var output *s3.GetObjectOutput
	err := retry(ctx, func() error {
		var err error
		output, err = s.client.GetObject(ctx, &s3.GetObjectInput{
			Bucket: aws.String(s.bucket),
			Key:    aws.String(key),
		})
		return err
	})
	return output, err
}

// 雨云对象存储偶发短暂超时。只对幂等的检查和读取做有限重试，避免把慢请求无限拖长。
func retry(ctx context.Context, operation func() error) error {
	var err error
	for attempt := 0; attempt < 3; attempt++ {
		err = operation()
		if err == nil {
			return nil
		}
		if attempt == 2 {
			break
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(time.Duration(attempt+1) * 150 * time.Millisecond):
		}
	}
	return err
}

func (s *Store) SavePNG(ctx context.Context, key string, data []byte) error {
	if int64(len(data)) > s.MaxObjectBytes() {
		return errors.New("生成图片超出容量限制")
	}
	_, err := s.client.PutObject(ctx, &s3.PutObjectInput{Bucket: aws.String(s.bucket), Key: aws.String(key), Body: bytes.NewReader(data), ContentType: aws.String("image/png")})
	return err
}

// Put 写入已经由业务层校验过的对象，保留原始图片格式和 MIME 类型。
func (s *Store) Put(ctx context.Context, key, contentType string, data []byte) error {
	if key == "" || contentType == "" || len(data) == 0 {
		return errors.New("对象写入参数无效")
	}
	if int64(len(data)) > s.MaxObjectBytes() {
		return errors.New("对象超出容量限制")
	}
	_, err := s.client.PutObject(ctx, &s3.PutObjectInput{
		Bucket:      aws.String(s.bucket),
		Key:         aws.String(key),
		Body:        bytes.NewReader(data),
		ContentType: aws.String(contentType),
	})
	return err
}

func (s *Store) Delete(ctx context.Context, key string) error {
	_, err := s.client.DeleteObject(ctx, &s3.DeleteObjectInput{
		Bucket: aws.String(s.bucket),
		Key:    aws.String(key),
	})
	return err
}

func (s *Store) MaxObjectBytes() int64 {
	return 64 * 1024 * 1024
}

func (s *Store) String() string {
	return "s3://" + s.bucket + "?force_path_style=" + strconv.FormatBool(s.client.Options().UsePathStyle)
}

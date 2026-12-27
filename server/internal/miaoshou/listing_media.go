package miaoshou

import (
	"context"
	"errors"
	"html"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

// 备图只依赖调用方显式提供的能力。本阶段未接入任何真实图片空间写入。
type MediaKey struct {
	Organization, Account, Scope, Asset, Revision, Specification string
	Width, Height                                                int
}
type PictureReceipt struct {
	ID     int64  `json:"appPictureId"`
	Path   string `json:"picturePath"`
	Width  int    `json:"width"`
	Height int    `json:"height"`
}
type PictureResult struct {
	Result string         `json:"result"`
	Code   string         `json:"code"`
	Data   PictureReceipt `json:"data"`
}
type PictureRequest struct {
	URL   string `json:"imgUrl"`
	Scene string `json:"scene"`
}
type PictureSpace interface {
	Authorized(context.Context, MediaKey) bool
	TemporarySource(context.Context, MediaKey) (string, error)
	Transfer(context.Context, PictureRequest) (PictureResult, error)
	Accepts(PictureResult) bool
	Visible(context.Context, MediaKey, PictureReceipt) bool
}
type mediaEntry struct {
	done    chan struct{}
	picture PictureReceipt
	err     error
}
type MediaPreparation struct {
	mu      sync.Mutex
	entries map[MediaKey]*mediaEntry
}

var errMediaUnknown = errors.New("图片转存结果待核实，禁止自动重试")
var errMediaDenied = errors.New("图片不可访问或未授权")

func httpsPicture(path string) bool {
	u, err := url.Parse(path)
	return err == nil && u.Scheme == "https" && u.Hostname() != "" && u.User == nil && u.Fragment == "" && !strings.ContainsAny(path, "\r\n\t <>\"'")
}
func (m *MediaPreparation) Prepare(ctx context.Context, space PictureSpace, key MediaKey) (PictureReceipt, error) {
	if key.Organization == "" || key.Account == "" || key.Scope == "" || key.Asset == "" || key.Revision == "" || key.Specification == "" || key.Width <= 0 || key.Height <= 0 || space == nil || !space.Authorized(ctx, key) {
		return PictureReceipt{}, errMediaDenied
	}
	m.mu.Lock()
	if m.entries == nil {
		m.entries = make(map[MediaKey]*mediaEntry)
	}
	entry, ok := m.entries[key]
	if !ok {
		entry = &mediaEntry{done: make(chan struct{})}
		m.entries[key] = entry
	}
	m.mu.Unlock()
	if ok {
		select {
		case <-ctx.Done():
			return PictureReceipt{}, ctx.Err()
		case <-entry.done:
		}
	} else {
		entry.picture, entry.err = preparePicture(ctx, space, key)
		close(entry.done)
		if entry.err != nil && !errors.Is(entry.err, errMediaUnknown) {
			m.mu.Lock()
			delete(m.entries, key)
			m.mu.Unlock()
		}
	}
	if entry.err != nil {
		return PictureReceipt{}, entry.err
	}
	if !space.Authorized(ctx, key) || !space.Visible(ctx, key, entry.picture) {
		return PictureReceipt{}, errMediaDenied
	}
	return entry.picture, nil
}
func preparePicture(ctx context.Context, space PictureSpace, key MediaKey) (PictureReceipt, error) {
	link, err := space.TemporarySource(ctx, key)
	if err != nil || !httpsPicture(link) || ctx.Err() != nil || !space.Authorized(ctx, key) {
		return PictureReceipt{}, errMediaDenied
	}
	result, err := space.Transfer(ctx, PictureRequest{URL: link, Scene: "product"})
	if err != nil {
		return PictureReceipt{}, errMediaUnknown
	}
	if !space.Accepts(result) {
		return PictureReceipt{}, errors.New("图片空间拒绝转存")
	}
	p := result.Data
	if p.ID <= 0 || p.Path == link || !httpsPicture(p.Path) || p.Width != key.Width || p.Height != key.Height {
		return PictureReceipt{}, errMediaUnknown
	}
	return p, nil
}

// 显式区分临时来源与最终地址；只有图片空间回执允许进入图文。
func ListingNotes(description, measurement string, details, sku []PictureReceipt, chart *PictureReceipt) (string, error) {
	if len(details) > 30 || strings.TrimSpace(description) == "" {
		return "", errors.New("描述为空或详情图超过 30 张")
	}
	for _, p := range sku {
		if p.ID <= 0 || !httpsPicture(p.Path) || utf8.RuneCountInString(p.Path) > 255 {
			return "", errors.New("选色图地址无效或过长")
		}
	}
	if chart != nil && (chart.ID <= 0 || !httpsPicture(chart.Path) || utf8.RuneCountInString(chart.Path) > 255) {
		return "", errors.New("尺码图地址无效或过长")
	}
	var notes strings.Builder
	paragraphs := func(text string) {
		if text == "" {
			return
		}
		for _, line := range strings.Split(strings.ReplaceAll(text, "\r\n", "\n"), "\n") {
			notes.WriteString("<p>" + html.EscapeString(line) + "</p>")
		}
	}
	paragraphs(description)
	for _, p := range details {
		if p.ID <= 0 || !httpsPicture(p.Path) {
			return "", errMediaDenied
		}
		notes.WriteString(`<img src="` + html.EscapeString(p.Path) + `">`)
	}
	paragraphs(measurement)
	if utf8.RuneCountInString(notes.String()) > 10000 {
		return "", errors.New("图文总长超过 10000 字符")
	}
	return notes.String(), nil
}

type CertificationFile struct {
	Organization, Shop, CID, ID, Type, URL string
	Expiration                             time.Time
}

var safeFileType = regexp.MustCompile("^(PDF|JPEG|PNG)$")

func (f CertificationFile) Applicable(org, shop, cid string, now time.Time) bool {
	return org != "" && shop != "" && cid != "" && f.Organization == org && f.Shop == shop && f.CID == cid && f.ID != "" && safeFileType.MatchString(f.Type) && httpsPicture(f.URL) && f.Expiration.After(now)
}

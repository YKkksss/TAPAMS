package assets

import "testing"

func validUploadRequest() UploadRequest {
	return UploadRequest{
		Kind:      "print_art",
		MimeType:  "image/png",
		SizeBytes: 1024,
		SHA256:    "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
	}
}

func TestValidateUpload(t *testing.T) {
	tests := []struct {
		name string
		edit func(*UploadRequest)
		want bool
	}{
		{name: "valid", want: true},
		{name: "unknown kind", edit: func(r *UploadRequest) { r.Kind = "unknown" }},
		{name: "zero size", edit: func(r *UploadRequest) { r.SizeBytes = 0 }},
		{name: "over size limit", edit: func(r *UploadRequest) { r.SizeBytes = 64*1024*1024 + 1 }},
		{name: "mime parameters", edit: func(r *UploadRequest) { r.MimeType = "image/png; charset=utf-8" }},
		{name: "short hash", edit: func(r *UploadRequest) { r.SHA256 = "abc" }},
		{name: "non hex hash", edit: func(r *UploadRequest) { r.SHA256 = "zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz" }},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			req := validUploadRequest()
			if test.edit != nil {
				test.edit(&req)
			}
			err := validateUpload(req)
			if (err == nil) != test.want {
				t.Fatalf("validateUpload() error=%v, want valid=%v", err, test.want)
			}
		})
	}
}

func TestValidateUploadAllowsDeclaredKinds(t *testing.T) {
	for _, kind := range []string{"source", "print_art", "template", "main", "sku", "detail", "archive_template", "archive_export", "manual_evidence"} {
		t.Run(kind, func(t *testing.T) {
			req := validUploadRequest()
			req.Kind = kind
			if err := validateUpload(req); err != nil {
				t.Fatalf("declared kind %q rejected: %v", kind, err)
			}
		})
	}
}

package usecase

import (
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/johannesboyne/gofakes3"
	"github.com/johannesboyne/gofakes3/backend/s3mem"

	"vutty/internal/domain"
	"vutty/internal/s3x"
)

// withFakeS3 gives the core a real S3 adapter on an in-memory S3 server, and returns that server's endpoint.
func withFakeS3(t *testing.T, h *harness) (endpoint string, seen *S3Config) {
	t.Helper()
	srv := httptest.NewServer(gofakes3.New(s3mem.New()).Server())
	t.Cleanup(srv.Close)
	seen = &S3Config{}
	h.core.OpenS3 = func(cfg S3Config) (S3FS, error) {
		*seen = cfg
		return s3x.Open(s3x.Config{Endpoint: cfg.Endpoint, Region: "us-east-1", AccessKey: cfg.AccessKey, SecretKey: cfg.SecretKey,
			Insecure: cfg.Insecure, PathStyle: cfg.PathStyle, Buckets: cfg.Buckets, StateDir: cfg.StateDir})
	}
	return strings.TrimPrefix(srv.URL, "http://"), seen
}

func s3Input(ep string) S3ConnInput {
	return S3ConnInput{Label: "minio", Provider: "minio", Endpoint: "http://" + ep, AccessKey: "AK", SecretKey: "SK", PathStyle: true}
}

func TestS3ConnKeepsTheSecretKeyInTheVault(t *testing.T) {
	h := newHarness(t).unlocked(t)
	ep, seen := withFakeS3(t, h)
	in := s3Input(ep)
	in.SecretKey = ""
	if _, err := h.app.S3Conn.Add(in); err == nil {
		t.Fatal("a storage with no secret key was saved")
	}
	in = s3Input(ep)
	x, err := h.app.S3Conn.Add(in)
	if err != nil {
		t.Fatal(err)
	}
	if !x.Insecure || x.Endpoint != ep || x.SecretRef == "" {
		t.Fatalf("%+v", x)
	}
	if b, _ := os.ReadFile(filepath.Join(h.core.DataDir, "vutty.db")); strings.Contains(string(b), `"SK"`) {
		t.Fatal("the secret key is in the database in clear")
	}
	in.SecretKey = "" // keeps the saved key
	in.Label = "renamed"
	if x, err = h.app.S3Conn.Update(x.ID, in); err != nil || x.Label != "renamed" {
		t.Fatalf("%+v %v", x, err)
	}
	res, err := h.app.S3Conn.Test(x.ID, in)
	if err != nil || len(res.Buckets) != 0 {
		t.Fatalf("%+v %v", res, err)
	}
	if seen.SecretKey != "SK" {
		t.Fatalf("the saved secret key was not used: %+v", seen)
	}
	in.Profile = "work" // a profile replaces the saved key
	if x, err = h.app.S3Conn.Update(x.ID, in); err != nil || x.SecretRef != "" || x.AccessKey != "" {
		t.Fatalf("%+v %v", x, err)
	}
	if err := h.app.S3Conn.Delete(x.ID); err != nil || len(h.app.S3Conn.List()) != 0 {
		t.Fatal(err)
	}
}

func TestS3StorageInTheFileScreen(t *testing.T) {
	h := newHarness(t).unlocked(t)
	ep, _ := withFakeS3(t, h)
	x, err := h.app.S3Conn.Add(s3Input(ep))
	if err != nil {
		t.Fatal(err)
	}
	info, err := h.app.Sftp.Open(S3ID(x.ID), "k")
	if err != nil {
		t.Fatal(err)
	}
	defer h.app.Sftp.Close(info.SID)
	if info.Kind != "s3" || info.Home != "/" || info.Host != "minio" {
		t.Fatalf("%+v", info)
	}
	if err := h.app.Sftp.Mkdir(info.SID, "/backups"); err != nil {
		t.Fatal(err)
	}
	src := t.TempDir()
	for _, n := range []string{"a.txt", "sub/b.txt"} {
		_ = os.MkdirAll(filepath.Dir(filepath.Join(src, n)), 0o700)
		if err := os.WriteFile(filepath.Join(src, n), []byte(n), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	res, err := h.app.Sftp.UploadAll(info.SID, []string{src}, "/backups", false)
	if err != nil || res.Files != 2 {
		t.Fatalf("%+v %v", res, err)
	}
	base := "/backups/" + filepath.Base(src)
	es, err := h.app.Sftp.List(info.SID, base)
	if err != nil || len(es) != 2 {
		t.Fatalf("%+v %v", es, err)
	}
	plan, err := h.app.Sftp.SyncPlan(info.SID, "sync-up", src, base)
	if err != nil || len(plan.Copy) != 0 {
		t.Fatalf("a folder just uploaded is not in sync: %+v %v", plan, err)
	}
	out := t.TempDir()
	if _, err := h.app.Sftp.DownloadAll(info.SID, []string{base}, out, false); err != nil {
		t.Fatal(err)
	}
	plan, err = h.app.Sftp.SyncPlan(info.SID, "sync-down", base, filepath.Join(out, filepath.Base(src)))
	if err != nil || len(plan.Copy) != 0 {
		t.Fatalf("a folder just downloaded is not in sync: %+v %v", plan, err)
	}
	link, err := h.app.Sftp.S3Presign(info.SID, base+"/a.txt", 3600)
	if err != nil || !strings.Contains(link, "X-Amz-Signature") {
		t.Fatalf("%q %v", link, err)
	}
	if err := h.app.Sftp.S3SetObjectInfo(info.SID, base+"/a.txt", domain.S3ObjectEdit{ContentType: "text/markdown"}); err != nil {
		t.Fatal(err)
	}
	if oi, _ := h.app.Sftp.S3ObjectInfo(info.SID, base+"/a.txt"); oi.ContentType != "text/markdown" {
		t.Fatalf("%+v", oi)
	}
	if bi, err := h.app.Sftp.S3BucketInfo(info.SID, base); err != nil || bi.Name != "backups" {
		t.Fatalf("%+v %v", bi, err)
	}
	if err := h.app.Sftp.Delete(info.SID, base, true); err != nil {
		t.Fatal(err)
	}
	if _, err := h.app.Sftp.S3Presign("nope", "/x/y", 60); err == nil {
		t.Fatal("a closed session made a link")
	}
}

func TestReadOnlyStorageRefusesChanges(t *testing.T) {
	h := newHarness(t).unlocked(t)
	ep, _ := withFakeS3(t, h)
	in := s3Input(ep)
	rw, err := h.app.S3Conn.Add(in)
	if err != nil {
		t.Fatal(err)
	}
	info, err := h.app.Sftp.Open(S3ID(rw.ID), "k")
	if err != nil {
		t.Fatal(err)
	}
	if err := h.app.Sftp.Mkdir(info.SID, "/docs"); err != nil {
		t.Fatal(err)
	}
	f := filepath.Join(t.TempDir(), "f.txt")
	_ = os.WriteFile(f, []byte("x"), 0o600)
	if _, err := h.app.Sftp.Upload(info.SID, f, "/docs", false); err != nil {
		t.Fatal(err)
	}
	_ = h.app.Sftp.Close(info.SID)

	in.Label, in.ReadOnly = "ro", true
	ro, err := h.app.S3Conn.Add(in)
	if err != nil {
		t.Fatal(err)
	}
	info, err = h.app.Sftp.Open(S3ID(ro.ID), "k")
	if err != nil {
		t.Fatal(err)
	}
	defer h.app.Sftp.Close(info.SID)
	if !info.ReadOnly {
		t.Fatal("the session does not say it is read-only")
	}
	if es, err := h.app.Sftp.List(info.SID, "/docs"); err != nil || len(es) != 1 {
		t.Fatalf("reading is allowed: %+v %v", es, err)
	}
	for name, err := range map[string]error{
		"mkdir":    h.app.Sftp.Mkdir(info.SID, "/docs/new"),
		"rename":   h.app.Sftp.Rename(info.SID, "/docs/f.txt", "/docs/g.txt"),
		"delete":   h.app.Sftp.Delete(info.SID, "/docs/f.txt", false),
		"metadata": h.app.Sftp.S3SetObjectInfo(info.SID, "/docs/f.txt", domain.S3ObjectEdit{}),
		"version":  h.app.Sftp.S3SetVersioning(info.SID, "/docs", true),
	} {
		if err == nil || !strings.Contains(err.Error(), "read-only") {
			t.Errorf("%s on a read-only storage: %v", name, err)
		}
	}
	if _, err := h.app.Sftp.Upload(info.SID, f, "/docs", true); err == nil {
		t.Error("upload on a read-only storage")
	}
	time.Sleep(10 * time.Millisecond)
}

func TestNormalizeS3Conn(t *testing.T) {
	ok := domain.S3Conn{Label: "r2", Provider: "R2", Endpoint: "https://acc.r2.cloudflarestorage.com/", AccessKey: "a"}
	if err := domain.NormalizeS3Conn(&ok); err != nil || ok.Endpoint != "acc.r2.cloudflarestorage.com" || ok.Insecure || ok.Provider != "r2" {
		t.Fatalf("%+v %v", ok, err)
	}
	aws := domain.S3Conn{Label: "aws", Provider: "aws", Bucket: " sv-cdn-dev,sv-cdn-qc  sv-cdn-dev; "}
	if err := domain.NormalizeS3Conn(&aws); err != nil || aws.Bucket != "sv-cdn-dev, sv-cdn-qc" {
		t.Fatalf("%q %v", aws.Bucket, err)
	}
	for _, bad := range []domain.S3Conn{
		{Label: ""},
		{Label: "x", Provider: "dropbox"},
		{Label: "x", Provider: "minio"},
		{Label: "x", Endpoint: "host/path"},
		{Label: "x", Endpoint: "host:99999"},
		{Label: "x", Bucket: "Not_Valid"},
		{Label: "x", Bucket: "good-one, Not_Valid"},
	} {
		b := bad
		if err := domain.NormalizeS3Conn(&b); err == nil {
			t.Errorf("%+v was accepted", bad)
		}
	}
	if bucketOf("/b/a/c") != "b" || bucketOf("/") != "" || bucketOf("b") != "b" {
		t.Fatal("bucketOf")
	}
}

package s3x

import (
	"bytes"
	"context"
	"errors"
	"io"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/johannesboyne/gofakes3"
	"github.com/johannesboyne/gofakes3/backend/s3mem"
	"github.com/minio/minio-go/v7"

	"vutty/internal/domain"
)

func fake(t *testing.T, cfg Config) *FS {
	t.Helper()
	srv := httptest.NewServer(gofakes3.New(s3mem.New()).Server())
	t.Cleanup(srv.Close)
	cfg.Endpoint = strings.TrimPrefix(srv.URL, "http://")
	cfg.Insecure, cfg.PathStyle, cfg.AccessKey, cfg.SecretKey, cfg.Region = true, true, "key", "secret", "us-east-1"
	if cfg.StateDir == "" {
		cfg.StateDir = t.TempDir()
	}
	buckets := cfg.Buckets
	cfg.Buckets = nil
	f, err := Open(cfg)
	if err != nil {
		t.Fatal(err)
	}
	if len(buckets) > 0 {
		for _, b := range buckets {
			if err := f.Mkdir("/" + b); err != nil {
				t.Fatal(err)
			}
		}
		cfg.Buckets = buckets
		if f, err = Open(cfg); err != nil {
			t.Fatal(err)
		}
	}
	return f
}

func names(es []domain.RemoteEntry) string {
	var out []string
	for _, e := range es {
		n := e.Name
		if e.IsDir {
			n += "/"
		}
		out = append(out, n)
	}
	return strings.Join(out, ",")
}

func write(t *testing.T, p string, data []byte) {
	t.Helper()
	if err := os.WriteFile(p, data, 0o600); err != nil {
		t.Fatal(err)
	}
}

func TestBucketsFoldersAndFiles(t *testing.T) {
	f := fake(t, Config{})
	if h, _ := f.Home(); h != "/" {
		t.Fatalf("home %q", h)
	}
	if err := f.Mkdir("/Bad_Name"); err == nil {
		t.Fatal("an invalid bucket name was accepted")
	}
	for _, p := range []string{"/photos", "/photos/2024", "/photos/2024/june"} {
		if err := f.Mkdir(p); err != nil {
			t.Fatalf("mkdir %s: %v", p, err)
		}
	}
	local := filepath.Join(t.TempDir(), "a.txt")
	write(t, local, []byte("hello"))
	if err := f.Upload(context.Background(), local, "/photos/2024/a.txt", false, nil); err != nil {
		t.Fatal(err)
	}
	if err := f.Upload(context.Background(), local, "/photos/2024/a.txt", false, nil); !errors.Is(err, ErrExists) {
		t.Fatalf("an existing object was replaced without overwrite: %v", err)
	}
	es, err := f.List("/")
	if err != nil || names(es) != "photos/" {
		t.Fatalf("buckets %q %v", names(es), err)
	}
	es, err = f.List("/photos/2024")
	if err != nil || names(es) != "a.txt,june/" {
		t.Fatalf("folder %q %v", names(es), err)
	}
	if es[0].Size != 5 || es[0].Path != "/photos/2024/a.txt" {
		t.Fatalf("entry %+v", es[0])
	}
	if st, err := f.Stat("/photos/2024"); err != nil || !st.IsDir {
		t.Fatalf("stat folder %+v %v", st, err)
	}
	if _, err := f.Stat("/photos/nothing"); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("stat missing: %v", err)
	}
	if _, err := f.List("/photos/nothing"); err == nil {
		t.Fatal("listing a missing folder did not fail")
	}
	if err := f.Chmod("/photos/2024/a.txt", 0o600); !errors.Is(err, ErrUnsupported) {
		t.Fatalf("chmod: %v", err)
	}
}

func TestRenameAndRemoveFolders(t *testing.T) {
	f := fake(t, Config{Buckets: []string{"data"}})
	if h, _ := f.Home(); h != "/data" {
		t.Fatalf("home %q", h)
	}
	if err := f.Mkdir("/other"); err == nil {
		t.Fatal("a second bucket was made on a connection limited to one")
	}
	dir := t.TempDir()
	for _, n := range []string{"x", "y"} {
		write(t, filepath.Join(dir, n), []byte(n))
		if err := f.Upload(context.Background(), filepath.Join(dir, n), "/data/old/sub/"+n, false, nil); err != nil {
			t.Fatal(err)
		}
	}
	if err := f.Rename("/data/old", "/data/new"); err != nil {
		t.Fatal(err)
	}
	if _, err := f.Stat("/data/old"); err == nil {
		t.Fatal("the old folder is still there")
	}
	if es, _ := f.List("/data/new/sub"); names(es) != "x,y" {
		t.Fatalf("after rename %q", names(es))
	}
	if err := f.Rename("/data/new/sub/x", "/data/new/sub/z"); err != nil {
		t.Fatal(err)
	}
	if err := f.Remove("/data/new", false); err == nil {
		t.Fatal("a folder with objects was removed without recursive")
	}
	if err := f.Remove("/data/new", true); err != nil {
		t.Fatal(err)
	}
	if es, _ := f.List("/data"); len(es) != 0 {
		t.Fatalf("left %q", names(es))
	}
	if _, err := f.List("/elsewhere"); err == nil {
		t.Fatal("a bucket outside the limit was listed")
	}
}

func TestMultipartUploadContinuesAfterAStop(t *testing.T) {
	state := t.TempDir()
	f := fake(t, Config{Buckets: []string{"big"}, StateDir: state})
	size := int64(3*minPart + 123)
	data := bytes.Repeat([]byte("0123456789abcdef"), int(size/16)+1)[:size]
	local := filepath.Join(t.TempDir(), "big.bin")
	write(t, local, data)

	ctx, cancel := context.WithCancelCause(context.Background())
	stopped := errors.New("paused")
	err := f.Upload(ctx, local, "/big/big.bin", false, func(done, total int64) {
		if done > minPart+minPart/2 {
			cancel(stopped)
		}
	})
	if !errors.Is(err, stopped) {
		t.Fatalf("upload was not stopped: %v", err)
	}
	if len(f.uploads) != 1 {
		t.Fatalf("the upload id was not kept: %v", f.uploads)
	}
	if b, _ := os.ReadFile(filepath.Join(state, stateFile)); !bytes.Contains(b, []byte("big.bin")) {
		t.Fatalf("state file %s", b)
	}
	var first int64 = -1
	if err := f.Upload(context.Background(), local, "/big/big.bin", false, func(done, total int64) {
		if first < 0 {
			first = done
		}
	}); err != nil {
		t.Fatal(err)
	}
	if first < minPart {
		t.Fatalf("the second upload started again from %d instead of reusing the first part", first)
	}
	if len(f.uploads) != 0 {
		t.Fatalf("the finished upload is still kept: %v", f.uploads)
	}
	got := filepath.Join(t.TempDir(), "back.bin")
	if err := f.Download(context.Background(), "/big/big.bin", got, false, nil); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(got); !bytes.Equal(b, data) {
		t.Fatal("the object is not the file that was sent")
	}
}

func TestDiscardedUploadIsAborted(t *testing.T) {
	f := fake(t, Config{Buckets: []string{"big"}})
	size := int64(2*minPart + 1)
	local := filepath.Join(t.TempDir(), "f")
	write(t, local, make([]byte, size))
	ctx, cancel := context.WithCancelCause(context.Background())
	_ = f.Upload(ctx, local, "/big/f", false, func(done, _ int64) {
		if done > minPart {
			cancel(domain.ErrTransferDiscarded)
		}
	})
	if len(f.uploads) != 0 {
		t.Fatalf("a discarded upload is still kept: %v", f.uploads)
	}
}

func TestDownloadContinuesFromPartialFile(t *testing.T) {
	f := fake(t, Config{Buckets: []string{"bkt"}})
	data := []byte(strings.Repeat("abcdefghij", 1000))
	src := filepath.Join(t.TempDir(), "s")
	write(t, src, data)
	if err := f.Upload(context.Background(), src, "/bkt/s", false, nil); err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	local := filepath.Join(dir, "s")
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	st, _ := f.c.StatObject(ctx, "bkt", "s", minio.StatObjectOptions{})
	part := filepath.Join(dir, ".s"+partSuffix+"-"+fingerprint("10000", st.ETag))
	write(t, part, data[:4000])
	var first int64 = -1
	if err := f.Download(context.Background(), "/bkt/s", local, false, func(done, _ int64) {
		if first < 0 {
			first = done
		}
	}); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(local); !bytes.Equal(b, data) {
		t.Fatal("the downloaded file is wrong")
	}
	if first < 4000 {
		t.Fatalf("download started from %d, not from the partial file", first)
	}
	if fi, _ := os.Stat(local); !fi.ModTime().Equal(st.LastModified) {
		t.Fatalf("local time %v, object time %v", fi.ModTime(), st.LastModified)
	}
	if err := f.Download(context.Background(), "/bkt/s", local, false, nil); !errors.Is(err, ErrExists) {
		t.Fatalf("an existing local file was replaced without overwrite: %v", err)
	}
}

func TestPresignAndObjectInfo(t *testing.T) {
	f := fake(t, Config{Buckets: []string{"web"}})
	src := filepath.Join(t.TempDir(), "index.html")
	write(t, src, []byte("<h1>hi</h1>"))
	if err := f.Upload(context.Background(), src, "/web/index.html", false, nil); err != nil {
		t.Fatal(err)
	}
	u, err := f.Presign("/web/index.html", time.Hour)
	if err != nil || !strings.Contains(u, "X-Amz-Signature") {
		t.Fatalf("presign %q %v", u, err)
	}
	if _, err := f.Presign("/web/index.html", 8*24*time.Hour); err == nil {
		t.Fatal("a link of more than 7 days was made")
	}
	info, err := f.ObjectInfo("/web/index.html")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(info.ContentType, "text/html") || info.Size != 11 {
		t.Fatalf("info %+v", info)
	}
	if err := f.SetObjectInfo("/web/index.html", domain.S3ObjectEdit{ContentType: "text/plain", CacheControl: "max-age=60", Metadata: map[string]string{"Owner": "ops"}}); err != nil {
		t.Fatal(err)
	}
	info, _ = f.ObjectInfo("/web/index.html")
	if info.ContentType != "text/plain" || info.Metadata["owner"] != "ops" {
		t.Fatalf("after edit %+v", info)
	}
	rc, _ := f.c.GetObject(context.Background(), "web", "index.html", minio.GetObjectOptions{})
	body, _ := io.ReadAll(rc)
	if string(body) != "<h1>hi</h1>" {
		t.Fatalf("the content changed: %q", body)
	}
}

func TestSplitAndPolicy(t *testing.T) {
	for in, want := range map[string][2]string{"/": {"", ""}, "/b": {"b", ""}, "/b/": {"b", ""}, "/b/a/c/": {"b", "a/c"}, "/b//a": {"b", "a"}} {
		b, k, err := split(in)
		if err != nil || b != want[0] || k != want[1] {
			t.Errorf("split(%q) = %q %q %v", in, b, k, err)
		}
	}
	for _, bad := range []string{"", "b/a", "/b\x00"} {
		if _, _, err := split(bad); err == nil {
			t.Errorf("split(%q) accepted", bad)
		}
	}
	public := `{"Statement":[{"Effect":"Allow","Principal":{"AWS":["*"]},"Action":"s3:GetObject","Resource":"arn:aws:s3:::b/*"}]}`
	private := `{"Statement":{"Effect":"Allow","Principal":{"AWS":"arn:aws:iam::1:root"},"Action":"s3:*"}}`
	narrowed := `{"Statement":[{"Effect":"Allow","Principal":"*","Action":"s3:GetObject","Condition":{"IpAddress":{"aws:SourceIp":"10.0.0.0/8"}}}]}`
	if !policyIsPublic(public) || policyIsPublic(private) || policyIsPublic(narrowed) {
		t.Fatal("policyIsPublic is wrong")
	}
	if !isPolicy(public) || isPolicy(`<?xml version="1.0"?><ListBucketResult/>`) || isPolicy(`{"Version":"2012-10-17"}`) {
		t.Fatal("isPolicy is wrong")
	}
	if partSize(1) != minPart || partSize(200<<30) < (200<<30)/maxParts {
		t.Fatal("partSize")
	}
}

// A key that may not list the buckets is given the names of its buckets: the root shows just those, and nothing else is reached.
func TestSeveralBuckets(t *testing.T) {
	f := fake(t, Config{Buckets: []string{"dev-assets", "qc-assets"}})
	if h, _ := f.Home(); h != "/" {
		t.Fatalf("home = %q, want / for several buckets", h)
	}
	es, err := f.List("/")
	if err != nil || len(es) != 2 || es[0].Name != "dev-assets" || es[1].Name != "qc-assets" || !es[0].IsDir {
		t.Fatalf("root = %+v, %v", es, err)
	}
	if _, err := f.List("/qc-assets"); err != nil {
		t.Fatal(err)
	}
	if _, err := f.List("/other"); err == nil {
		t.Fatal("a bucket not set on the connection was reached")
	}
	if err := f.Mkdir("/new-bucket"); err == nil {
		t.Fatal("made a bucket on a connection limited to some buckets")
	}
	if err := f.Ping(); err != nil {
		t.Fatal(err)
	}
}

// Amazon S3 answers a HEAD to the wrong region with a bare 301 that carries the bucket's region: it is read, and said plainly.
func TestWrongRegion(t *testing.T) {
	moved := minio.ErrorResponse{Code: "301 Moved Permanently", StatusCode: 301, Region: "ap-southeast-1"}
	if r := wrongRegion(moved); r != "ap-southeast-1" {
		t.Fatalf("region = %q", r)
	}
	if wrongRegion(minio.ErrorResponse{Code: "AccessDenied", StatusCode: 403}) != "" || wrongRegion(nil) != "" {
		t.Fatal("not a region error")
	}
	if msg := friendly(moved).Error(); !strings.Contains(msg, "ap-southeast-1") {
		t.Fatalf("message = %q", msg)
	}
}

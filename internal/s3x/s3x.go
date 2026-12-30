// Package s3x adapts github.com/minio/minio-go to the app's RemoteFS port, so that an S3 storage (Amazon S3, R2, MinIO,
// Wasabi…) is browsed and transferred like an SFTP host.
//
// Paths are /bucket/key. "/" lists the buckets (or holds only the one bucket the connection is limited to). S3 has no
// folders: a folder is a key prefix ending in "/", and New Folder writes an empty "name/" object so that it shows before
// anything is put in it. Rename is a copy then a delete, Chmod is not supported.
//
// Uploads of more than one part are multipart uploads whose id is kept in a small state file, keyed by the target and the
// size and time of the source: an upload that stops (Pause, a lost connection, the app closed) continues with the parts
// the server already has. Downloads go to a partial file named after the object's size and ETag, and continue with a
// ranged GET.
package s3x

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"hash/fnv"
	"io"
	"mime"
	"net"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/minio/minio-go/v7"
	"github.com/minio/minio-go/v7/pkg/credentials"
	"github.com/minio/minio-go/v7/pkg/tags"

	"vutty/internal/domain"
)

var (
	// ErrExists is returned when the target exists and overwrite was not requested.
	ErrExists = errors.New("already exists")
	// ErrBadPath is returned for a path that is not /bucket/key.
	ErrBadPath = errors.New("invalid path")
	// ErrUnsupported is returned for what S3 cannot do (permissions, renaming a bucket).
	ErrUnsupported = errors.New("not supported by S3 storage")
)

const (
	partSuffix = ".vutty-part"
	minPart    = 8 << 20 // the smallest part of a multipart upload this package sends (S3 needs at least 5 MiB)
	maxParts   = 9000    // S3 allows 10 000; the rest is left as room
	opTimeout  = 60 * time.Second
	stateFile  = "s3-uploads.json"
)

// Config is how to reach a storage.
type Config struct {
	Endpoint  string // host[:port]; "" is Amazon S3
	Region    string
	AccessKey string
	SecretKey string
	// Profile, when set, reads the keys from that profile of the AWS credentials file (CredentialsFile, or ~/.aws/credentials).
	Profile         string
	CredentialsFile string
	Insecure        bool // plain HTTP
	PathStyle       bool
	// Buckets, when set, are the only buckets shown: for a key that may not list the buckets (no s3:ListAllMyBuckets), or to
	// keep a storage to the buckets of one project.
	Buckets []string
	// Dial, when set, opens the TCP connections (through an SSH connection, for a storage on a private network).
	Dial func(ctx context.Context, network, addr string) (net.Conn, error)
	// StateDir keeps the ids of unfinished multipart uploads, so they continue after the app is restarted ("" keeps them in memory).
	StateDir string
	// SkipVerify accepts any TLS certificate (a self-signed MinIO). Off unless asked.
	SkipVerify bool
}

// FS is an open S3 storage.
type FS struct {
	c   *minio.Client
	cfg Config

	mu      sync.Mutex
	uploads map[string]string // resume key -> upload id
}

// Open connects and checks that the keys work: it lists the buckets, or looks for the one bucket when the connection is
// limited to it.
func Open(cfg Config) (*FS, error) {
	c, err := newClient(cfg)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	for _, b := range cfg.Buckets {
		ok, err := c.BucketExists(ctx, b)
		if r := wrongRegion(err); r != "" && cfg.Endpoint == "" && r != cfg.Region {
			// Amazon S3 answers 301 with the bucket's region when the connection names another one: use that region
			cfg.Region = r
			if c, err = newClient(cfg); err != nil {
				return nil, err
			}
			ok, err = c.BucketExists(ctx, b)
		}
		if err != nil {
			return nil, fmt.Errorf("bucket %s: %w", b, friendly(err))
		}
		if !ok {
			return nil, fmt.Errorf("the bucket %q does not exist", b)
		}
	}
	f := &FS{c: c, cfg: cfg, uploads: map[string]string{}}
	f.loadState()
	if len(cfg.Buckets) == 0 {
		if _, err := c.ListBuckets(ctx); err != nil {
			if minio.ToErrorResponse(err).Code == "AccessDenied" {
				// common: a key limited to some buckets has no s3:ListAllMyBuckets
				return nil, errors.New("the key may not list the buckets (no s3:ListAllMyBuckets): enter the bucket names in Bucket")
			}
			return nil, friendly(err)
		}
	}
	return f, nil
}

// newClient makes the S3 client of a connection (it does not connect yet).
func newClient(cfg Config) (*minio.Client, error) {
	ep := cfg.Endpoint
	if ep == "" {
		ep = "s3.amazonaws.com"
	}
	var creds *credentials.Credentials
	if cfg.Profile != "" {
		creds = credentials.NewFileAWSCredentials(cfg.CredentialsFile, cfg.Profile)
	} else {
		creds = credentials.NewStaticV4(cfg.AccessKey, cfg.SecretKey, "")
	}
	tr := http.DefaultTransport.(*http.Transport).Clone()
	if cfg.Dial != nil {
		tr.DialContext = cfg.Dial
		tr.Proxy = nil
	}
	if cfg.SkipVerify {
		tr.TLSClientConfig = &tls.Config{InsecureSkipVerify: true} //nolint:gosec // asked for explicitly, for a self-signed storage
	}
	lookup := minio.BucketLookupAuto
	if cfg.PathStyle {
		lookup = minio.BucketLookupPath
	}
	return minio.New(ep, &minio.Options{Creds: creds, Secure: !cfg.Insecure, Region: cfg.Region, BucketLookup: lookup, Transport: tr})
}

// wrongRegion gives the region a bucket is in when err says the request went to another region ("" otherwise). A HEAD
// request has no body, so the answer is only a 301 with the x-amz-bucket-region header.
func wrongRegion(err error) string {
	if err == nil {
		return ""
	}
	r := minio.ToErrorResponse(err)
	if r.StatusCode == http.StatusMovedPermanently || r.Code == "PermanentRedirect" || r.Code == "AuthorizationHeaderMalformed" {
		return r.Region
	}
	return ""
}

// friendly turns the S3 error codes people meet most into a sentence that says what to do.
func friendly(err error) error {
	if err == nil {
		return nil
	}
	r := minio.ToErrorResponse(err)
	if r.StatusCode == http.StatusMovedPermanently {
		r.Code = "PermanentRedirect"
	}
	switch r.Code {
	case "InvalidAccessKeyId":
		return errors.New("the access key is not known to this service")
	case "SignatureDoesNotMatch":
		return errors.New("the secret key is wrong")
	case "AccessDenied":
		return errors.New("access denied: the key may not do this")
	case "RequestTimeTooSkewed":
		return errors.New("the clock of this computer is too far off: set the time and try again")
	case "NoSuchBucket":
		return errors.New("that bucket does not exist")
	case "BucketNotEmpty":
		return errors.New("the bucket is not empty")
	case "BucketAlreadyExists", "BucketAlreadyOwnedByYou":
		return errors.New("a bucket with that name already exists")
	case "PermanentRedirect", "AuthorizationHeaderMalformed":
		if r.Region != "" {
			return fmt.Errorf("the bucket is in region %s: set that region on the connection", r.Region)
		}
		return errors.New("the bucket is in another region: set the region on the connection")
	}
	return err
}

func ctxOp() (context.Context, context.CancelFunc) {
	return context.WithTimeout(context.Background(), opTimeout)
}

// Close forgets the connection (S3 has none to close).
func (f *FS) Close() error { return nil }

// Ping checks the storage can still be reached, for the keepalive of the file screen.
func (f *FS) Ping() error {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	if len(f.cfg.Buckets) > 0 {
		_, err := f.c.BucketExists(ctx, f.cfg.Buckets[0])
		return err
	}
	_, err := f.c.ListBuckets(ctx)
	return err
}

// Home is the list of buckets, or the one bucket the connection is limited to.
func (f *FS) Home() (string, error) {
	if len(f.cfg.Buckets) == 1 {
		return "/" + f.cfg.Buckets[0], nil
	}
	return "/", nil
}

// split turns /bucket/a/b into ("bucket", "a/b"). A trailing slash is dropped from the key.
func split(p string) (bucket, key string, err error) {
	if p == "" || p[0] != '/' || strings.ContainsRune(p, 0) {
		return "", "", fmt.Errorf("%w: %q", ErrBadPath, p)
	}
	p = path.Clean(p)
	if p == "/" {
		return "", "", nil
	}
	rest := p[1:]
	if i := strings.IndexByte(rest, '/'); i >= 0 {
		return rest[:i], rest[i+1:], nil
	}
	return rest, "", nil
}

func (f *FS) bucketAllowed(b string) error {
	if len(f.cfg.Buckets) > 0 && !slices.Contains(f.cfg.Buckets, b) {
		return fmt.Errorf("this connection only reaches the buckets %s", strings.Join(f.cfg.Buckets, ", "))
	}
	return nil
}

func dirEntry(name, p string, mod time.Time) domain.RemoteEntry {
	return domain.RemoteEntry{Name: name, Path: p, Mode: "drwxr-xr-x", ModTime: mod, IsDir: true}
}

func fileEntry(name, p string, o minio.ObjectInfo) domain.RemoteEntry {
	return domain.RemoteEntry{Name: name, Path: p, Size: o.Size, Mode: "-rw-r--r--", ModTime: o.LastModified, Class: o.StorageClass}
}

// List gives the buckets at "/", and inside a bucket the objects and "folders" right under the given prefix.
func (f *FS) List(dir string) ([]domain.RemoteEntry, error) {
	b, key, err := split(dir)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()
	if b == "" {
		if len(f.cfg.Buckets) > 0 {
			out := make([]domain.RemoteEntry, 0, len(f.cfg.Buckets))
			for _, x := range f.cfg.Buckets {
				out = append(out, dirEntry(x, "/"+x, time.Time{}))
			}
			return out, nil
		}
		bs, err := f.c.ListBuckets(ctx)
		if err != nil {
			return nil, friendly(err)
		}
		out := make([]domain.RemoteEntry, 0, len(bs))
		for _, x := range bs {
			out = append(out, dirEntry(x.Name, "/"+x.Name, x.CreationDate))
		}
		return out, nil
	}
	if err := f.bucketAllowed(b); err != nil {
		return nil, err
	}
	prefix := ""
	if key != "" {
		prefix = key + "/"
	}
	out := []domain.RemoteEntry{}
	seen := map[string]bool{}
	for o := range f.c.ListObjects(ctx, b, minio.ListObjectsOptions{Prefix: prefix}) {
		if o.Err != nil {
			return nil, friendly(o.Err)
		}
		if o.Key == prefix { // the marker of the folder itself
			continue
		}
		name := strings.TrimPrefix(o.Key, prefix)
		if strings.HasSuffix(name, "/") {
			name = strings.TrimSuffix(name, "/")
			if name == "" || seen["d:"+name] {
				continue
			}
			seen["d:"+name] = true
			out = append(out, dirEntry(name, path.Join("/", b, prefix+name), o.LastModified))
			continue
		}
		if name == "" || strings.Contains(name, "/") {
			continue
		}
		out = append(out, fileEntry(name, path.Join("/", b, o.Key), o))
	}
	if len(out) == 0 && key != "" { // an empty listing of a prefix that does not exist at all is an error, as for a missing folder
		if _, err := f.Stat(dir); err != nil {
			return nil, err
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out, nil
}

// Stat describes an object, a folder (a prefix with something under it, or its marker) or a bucket.
func (f *FS) Stat(p string) (domain.RemoteEntry, error) {
	b, key, err := split(p)
	if err != nil {
		return domain.RemoteEntry{}, err
	}
	if b == "" {
		return dirEntry("/", "/", time.Time{}), nil
	}
	if err := f.bucketAllowed(b); err != nil {
		return domain.RemoteEntry{}, err
	}
	ctx, cancel := ctxOp()
	defer cancel()
	if key == "" {
		ok, err := f.c.BucketExists(ctx, b)
		if err != nil {
			return domain.RemoteEntry{}, friendly(err)
		}
		if !ok {
			return domain.RemoteEntry{}, fmt.Errorf("%s: %w", p, os.ErrNotExist)
		}
		return dirEntry(b, "/"+b, time.Time{}), nil
	}
	o, err := f.c.StatObject(ctx, b, key, minio.StatObjectOptions{})
	if err == nil {
		return fileEntry(path.Base(key), path.Join("/", b, key), o), nil
	}
	if r := minio.ToErrorResponse(err); r.Code != "NoSuchKey" && r.StatusCode != http.StatusNotFound {
		return domain.RemoteEntry{}, friendly(err)
	}
	if f.hasPrefix(ctx, b, key+"/") {
		return dirEntry(path.Base(key), path.Join("/", b, key), time.Time{}), nil
	}
	return domain.RemoteEntry{}, fmt.Errorf("%s: %w", p, os.ErrNotExist)
}

func (f *FS) hasPrefix(ctx context.Context, b, prefix string) bool {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	for o := range f.c.ListObjects(ctx, b, minio.ListObjectsOptions{Prefix: prefix, MaxKeys: 1, Recursive: true}) {
		return o.Err == nil
	}
	return false
}

// Mkdir makes a bucket at the top, and a folder marker ("name/") inside a bucket.
func (f *FS) Mkdir(p string) error {
	b, key, err := split(p)
	if err != nil {
		return err
	}
	if b == "" {
		return fmt.Errorf("%w: %q", ErrBadPath, p)
	}
	ctx, cancel := ctxOp()
	defer cancel()
	if key == "" {
		if len(f.cfg.Buckets) > 0 {
			return errors.New("this connection is limited to the buckets set on it: it cannot make another")
		}
		if !domain.ValidBucketName(b) {
			return fmt.Errorf("%q is not a valid bucket name: use 3 to 63 lower-case letters, digits, dots and dashes", b)
		}
		return friendly(f.c.MakeBucket(ctx, b, minio.MakeBucketOptions{Region: f.cfg.Region}))
	}
	if err := f.bucketAllowed(b); err != nil {
		return err
	}
	_, err = f.c.PutObject(ctx, b, key+"/", strings.NewReader(""), 0, minio.PutObjectOptions{ContentType: "application/x-directory"})
	return friendly(err)
}

// Chmod is not something S3 has.
func (f *FS) Chmod(string, uint32) error { return ErrUnsupported }

// Rename copies then deletes: an object, or every object under a folder. Buckets cannot be renamed.
func (f *FS) Rename(from, to string) error {
	fb, fk, err := split(from)
	if err != nil {
		return err
	}
	tb, tk, err := split(to)
	if err != nil {
		return err
	}
	if fk == "" || tk == "" {
		return fmt.Errorf("a bucket cannot be renamed: %w", ErrUnsupported)
	}
	if err := f.bucketAllowed(fb); err != nil {
		return err
	}
	if err := f.bucketAllowed(tb); err != nil {
		return err
	}
	st, err := f.Stat(from)
	if err != nil {
		return err
	}
	if _, err := f.Stat(to); err == nil {
		return fmt.Errorf("%s: %w", to, ErrExists)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Minute)
	defer cancel()
	if !st.IsDir {
		if err := f.copyObject(ctx, fb, fk, tb, tk, st.Size); err != nil {
			return err
		}
		return friendly(f.c.RemoveObject(ctx, fb, fk, minio.RemoveObjectOptions{}))
	}
	src := fk + "/"
	var moved []string
	for o := range f.c.ListObjects(ctx, fb, minio.ListObjectsOptions{Prefix: src, Recursive: true}) {
		if o.Err != nil {
			return friendly(o.Err)
		}
		if err := f.copyObject(ctx, fb, o.Key, tb, tk+"/"+strings.TrimPrefix(o.Key, src), o.Size); err != nil {
			return err
		}
		moved = append(moved, o.Key)
	}
	return f.removeKeys(ctx, fb, moved)
}

// copyObject copies on the server; above 5 GiB a single copy is refused, so the copy is made in parts.
func (f *FS) copyObject(ctx context.Context, fb, fk, tb, tk string, size int64) error {
	src := minio.CopySrcOptions{Bucket: fb, Object: fk}
	dst := minio.CopyDestOptions{Bucket: tb, Object: tk}
	var err error
	if size > 5<<30 {
		_, err = f.c.ComposeObject(ctx, dst, src)
	} else {
		_, err = f.c.CopyObject(ctx, dst, src)
	}
	return friendly(err)
}

func (f *FS) removeKeys(ctx context.Context, b string, keys []string) error {
	ch := make(chan minio.ObjectInfo)
	go func() {
		defer close(ch)
		for _, k := range keys {
			select {
			case ch <- minio.ObjectInfo{Key: k}:
			case <-ctx.Done():
				return
			}
		}
	}()
	for e := range f.c.RemoveObjects(ctx, b, ch, minio.RemoveObjectsOptions{}) {
		if e.Err != nil {
			return friendly(e.Err)
		}
	}
	return nil
}

// Remove deletes an object, a folder (with recursive: everything under it), or a bucket (with recursive: emptied first).
func (f *FS) Remove(p string, recursive bool) error {
	b, key, err := split(p)
	if err != nil {
		return err
	}
	if b == "" {
		return fmt.Errorf("%w: %q", ErrBadPath, p)
	}
	if err := f.bucketAllowed(b); err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Minute)
	defer cancel()
	if key == "" {
		if len(f.cfg.Buckets) > 0 {
			return errors.New("this connection is limited to the buckets set on it: it cannot delete one")
		}
		if recursive {
			if err := f.removePrefix(ctx, b, ""); err != nil {
				return err
			}
		}
		return friendly(f.c.RemoveBucket(ctx, b))
	}
	st, err := f.Stat(p)
	if err != nil {
		return err
	}
	if !st.IsDir {
		return friendly(f.c.RemoveObject(ctx, b, key, minio.RemoveObjectOptions{}))
	}
	if !recursive {
		ctx2, cancel2 := context.WithCancel(ctx)
		defer cancel2()
		for o := range f.c.ListObjects(ctx2, b, minio.ListObjectsOptions{Prefix: key + "/", Recursive: true}) {
			if o.Err == nil && o.Key != key+"/" {
				return errors.New("the folder is not empty")
			}
		}
		return friendly(f.c.RemoveObject(ctx, b, key+"/", minio.RemoveObjectOptions{}))
	}
	return f.removePrefix(ctx, b, key+"/")
}

func (f *FS) removePrefix(ctx context.Context, b, prefix string) error {
	var keys []string
	for o := range f.c.ListObjects(ctx, b, minio.ListObjectsOptions{Prefix: prefix, Recursive: true}) {
		if o.Err != nil {
			return friendly(o.Err)
		}
		keys = append(keys, o.Key)
	}
	return f.removeKeys(ctx, b, keys)
}

// ---- transfers ----

func fingerprint(parts ...string) string {
	h := fnv.New32a()
	_, _ = io.WriteString(h, strings.Join(parts, "\x00"))
	return fmt.Sprintf("%08x", h.Sum32())
}

func discard(ctx context.Context) bool {
	return errors.Is(context.Cause(ctx), domain.ErrTransferDiscarded)
}

// progressReader reports how many bytes went through and stops when ctx ends.
type progressReader struct {
	ctx      context.Context
	r        io.Reader
	done     int64
	total    int64
	progress func(done, total int64)
	last     time.Time
}

func (p *progressReader) Read(b []byte) (int, error) {
	if err := context.Cause(p.ctx); err != nil {
		return 0, err
	}
	n, err := p.r.Read(b)
	p.done += int64(n)
	if p.progress != nil && (time.Since(p.last) > 100*time.Millisecond || err == io.EOF) {
		p.last = time.Now()
		p.progress(p.done, p.total)
	}
	return n, err
}

// partSize is the size of each part: at least minPart, and big enough that the file fits in maxParts parts.
func partSize(size int64) int64 {
	ps := int64(minPart)
	if need := (size + maxParts - 1) / maxParts; need > ps {
		ps = (need + (1<<20 - 1)) &^ (1<<20 - 1)
	}
	return ps
}

func contentType(name string) string {
	if t := mime.TypeByExtension(filepath.Ext(name)); t != "" {
		return t
	}
	return "application/octet-stream"
}

// Upload sends a local file to /bucket/key. A file bigger than one part goes as a multipart upload that continues where it
// stopped when the same file is sent to the same place again.
func (f *FS) Upload(ctx context.Context, local, remote string, overwrite bool, progress func(done, total int64)) (err error) {
	b, key, err := split(remote)
	if err != nil {
		return err
	}
	if b == "" || key == "" {
		return fmt.Errorf("%w: a file goes inside a bucket", ErrBadPath)
	}
	if err := f.bucketAllowed(b); err != nil {
		return err
	}
	st, err := os.Stat(local)
	if err != nil {
		return err
	}
	if st.IsDir() {
		return errors.New("choose a file, not a folder")
	}
	if !overwrite {
		sctx, cancel := ctxOp()
		_, serr := f.c.StatObject(sctx, b, key, minio.StatObjectOptions{})
		cancel()
		if serr == nil {
			return fmt.Errorf("%s: %w", remote, ErrExists)
		}
	}
	src, err := os.Open(local)
	if err != nil {
		return err
	}
	defer src.Close()
	size := st.Size()
	opts := minio.PutObjectOptions{ContentType: contentType(local)}
	ps := partSize(size)
	if size <= ps {
		pr := &progressReader{ctx: ctx, r: src, total: size, progress: progress}
		_, err = f.c.PutObject(ctx, b, key, pr, size, opts)
		if err != nil && context.Cause(ctx) != nil {
			return context.Cause(ctx)
		}
		return friendly(err)
	}
	return f.multipart(ctx, src, b, key, size, ps, st.ModTime(), opts, progress)
}

func (f *FS) multipart(ctx context.Context, src *os.File, b, key string, size, ps int64, mod time.Time, opts minio.PutObjectOptions, progress func(done, total int64)) (err error) {
	core := minio.Core{Client: f.c}
	rkey := strings.Join([]string{f.cfg.Endpoint, b, key, fingerprint(fmt.Sprint(size), fmt.Sprint(mod.UnixNano()), fmt.Sprint(ps))}, "|")
	have := map[int]minio.ObjectPart{}
	uploadID := f.getUpload(rkey)
	if uploadID != "" {
		marker := 0
		for {
			res, lerr := core.ListObjectParts(ctx, b, key, uploadID, marker, 1000)
			if lerr != nil {
				uploadID, have = "", map[int]minio.ObjectPart{} // gone (aborted, or expired by a lifecycle rule): start again
				break
			}
			for _, p := range res.ObjectParts {
				have[p.PartNumber] = p
			}
			if !res.IsTruncated {
				break
			}
			marker = res.NextPartNumberMarker
		}
	}
	if uploadID == "" {
		if uploadID, err = core.NewMultipartUpload(ctx, b, key, opts); err != nil {
			return friendly(err)
		}
		f.setUpload(rkey, uploadID)
	}
	defer func() {
		if err != nil && discard(ctx) {
			actx, cancel := ctxOp()
			_ = core.AbortMultipartUpload(actx, b, key, uploadID)
			cancel()
			f.setUpload(rkey, "")
		}
	}()
	n := int((size + ps - 1) / ps)
	parts := make([]minio.CompletePart, 0, n)
	var done int64
	for i := 1; i <= n; i++ {
		off := int64(i-1) * ps
		length := ps
		if off+length > size {
			length = size - off
		}
		if p, ok := have[i]; ok && p.Size == length {
			parts = append(parts, minio.CompletePart{PartNumber: i, ETag: p.ETag})
			done += length
			if progress != nil {
				progress(done, size)
			}
			continue
		}
		pr := &progressReader{ctx: ctx, r: io.NewSectionReader(src, off, length), total: size, done: done, progress: progress}
		part, perr := core.PutObjectPart(ctx, b, key, uploadID, i, pr, length, minio.PutObjectPartOptions{})
		if perr != nil {
			if c := context.Cause(ctx); c != nil {
				return c
			}
			return friendly(perr)
		}
		parts = append(parts, minio.CompletePart{PartNumber: i, ETag: part.ETag})
		done += length
	}
	if _, err = core.CompleteMultipartUpload(ctx, b, key, uploadID, parts, opts); err != nil {
		return friendly(err)
	}
	f.setUpload(rkey, "")
	return nil
}

// Download fetches /bucket/key into a local file, through a partial file that a later download of the same object continues.
func (f *FS) Download(ctx context.Context, remote, local string, overwrite bool, progress func(done, total int64)) (err error) {
	b, key, err := split(remote)
	if err != nil {
		return err
	}
	if b == "" || key == "" {
		return fmt.Errorf("%w: choose a file", ErrBadPath)
	}
	if err := f.bucketAllowed(b); err != nil {
		return err
	}
	if !filepath.IsAbs(local) {
		return fmt.Errorf("%w: local path must be absolute", ErrBadPath)
	}
	if !overwrite {
		if _, err := os.Lstat(local); err == nil {
			return fmt.Errorf("%s: %w", local, ErrExists)
		}
	}
	sctx, cancel := ctxOp()
	st, err := f.c.StatObject(sctx, b, key, minio.StatObjectOptions{})
	cancel()
	if err != nil {
		return friendly(err)
	}
	partPath := filepath.Join(filepath.Dir(local), "."+filepath.Base(local)+partSuffix+"-"+fingerprint(fmt.Sprint(st.Size), st.ETag))
	var offset int64
	if have, serr := os.Stat(partPath); serr == nil && have.Mode().IsRegular() && have.Size() <= st.Size {
		offset = have.Size()
	}
	tmp, err := os.OpenFile(partPath, os.O_WRONLY|os.O_CREATE, 0o600)
	if err != nil {
		return err
	}
	closed := false
	defer func() {
		if !closed {
			_ = tmp.Close()
		}
		if err != nil && discard(ctx) {
			_ = os.Remove(partPath)
		}
	}()
	if err = tmp.Truncate(offset); err != nil {
		return err
	}
	if _, err = tmp.Seek(offset, io.SeekStart); err != nil {
		return err
	}
	if offset < st.Size {
		opts := minio.GetObjectOptions{}
		_ = opts.SetMatchETag(st.ETag) // the object must not change between two parts of the download
		if offset > 0 {
			if err = opts.SetRange(offset, 0); err != nil {
				return err
			}
		}
		obj, gerr := f.c.GetObject(ctx, b, key, opts)
		if gerr != nil {
			return friendly(gerr)
		}
		defer obj.Close()
		pr := &progressReader{ctx: ctx, r: obj, done: offset, total: st.Size, progress: progress}
		if _, err = io.Copy(tmp, pr); err != nil {
			if c := context.Cause(ctx); c != nil {
				return c
			}
			return friendly(err)
		}
	}
	if progress != nil {
		progress(st.Size, st.Size)
	}
	if err = tmp.Chmod(0o644); err != nil {
		return err
	}
	closed = true
	if err = tmp.Close(); err != nil {
		return err
	}
	_ = os.Chtimes(partPath, st.LastModified, st.LastModified) // so a sync sees the copy as up to date
	return os.Rename(partPath, local)
}

// ---- resume state ----

func (f *FS) statePath() string {
	if f.cfg.StateDir == "" {
		return ""
	}
	return filepath.Join(f.cfg.StateDir, stateFile)
}

var stateMu sync.Mutex // the state file is shared by every open storage

func (f *FS) loadState() {
	p := f.statePath()
	if p == "" {
		return
	}
	stateMu.Lock()
	defer stateMu.Unlock()
	if b, err := os.ReadFile(p); err == nil {
		_ = json.Unmarshal(b, &f.uploads)
	}
	if f.uploads == nil {
		f.uploads = map[string]string{}
	}
}

func (f *FS) getUpload(k string) string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.uploads[k]
}

func (f *FS) setUpload(k, id string) {
	f.mu.Lock()
	if id == "" {
		delete(f.uploads, k)
	} else {
		f.uploads[k] = id
	}
	snapshot := make(map[string]string, len(f.uploads))
	for a, b := range f.uploads {
		snapshot[a] = b
	}
	f.mu.Unlock()
	p := f.statePath()
	if p == "" {
		return
	}
	stateMu.Lock()
	defer stateMu.Unlock()
	cur := map[string]string{} // another open storage may have written its own uploads meanwhile
	if b, err := os.ReadFile(p); err == nil {
		_ = json.Unmarshal(b, &cur)
	}
	if id == "" {
		delete(cur, k)
	}
	for a, b := range snapshot {
		cur[a] = b
	}
	if b, err := json.Marshal(cur); err == nil {
		_ = os.MkdirAll(filepath.Dir(p), 0o700)
		_ = os.WriteFile(p, b, 0o600)
	}
}

// ---- what only S3 has ----

func (f *FS) object(p string) (string, string, error) {
	b, key, err := split(p)
	if err != nil {
		return "", "", err
	}
	if b == "" || key == "" {
		return "", "", fmt.Errorf("%w: choose a file", ErrBadPath)
	}
	return b, key, f.bucketAllowed(b)
}

// Presign makes a link that downloads the object without any key, until it expires (at most 7 days, the S3 limit).
func (f *FS) Presign(p string, expires time.Duration) (string, error) {
	b, key, err := f.object(p)
	if err != nil {
		return "", err
	}
	if expires <= 0 || expires > 7*24*time.Hour {
		return "", errors.New("a link can last from one minute to seven days")
	}
	ctx, cancel := ctxOp()
	defer cancel()
	u, err := f.c.PresignedGetObject(ctx, b, key, expires, nil)
	if err != nil {
		return "", friendly(err)
	}
	return u.String(), nil
}

// ObjectInfo reads the headers, metadata and tags of an object.
func (f *FS) ObjectInfo(p string) (domain.S3ObjectInfo, error) {
	b, key, err := f.object(p)
	if err != nil {
		return domain.S3ObjectInfo{}, err
	}
	ctx, cancel := ctxOp()
	defer cancel()
	o, err := f.c.StatObject(ctx, b, key, minio.StatObjectOptions{})
	if err != nil {
		return domain.S3ObjectInfo{}, friendly(err)
	}
	out := domain.S3ObjectInfo{Path: p, Size: o.Size, ModTime: o.LastModified, ETag: o.ETag, ContentType: o.ContentType,
		CacheControl: o.Metadata.Get("Cache-Control"), Class: o.StorageClass, VersionID: o.VersionID, Metadata: map[string]string{}, Tags: map[string]string{}}
	if out.Class == "" {
		out.Class = "STANDARD"
	}
	for k, v := range o.UserMetadata {
		out.Metadata[strings.ToLower(k)] = v
	}
	if t, err := f.c.GetObjectTagging(ctx, b, key, minio.GetObjectTaggingOptions{}); err == nil && t != nil {
		out.Tags = t.ToMap()
	}
	return out, nil
}

// SetObjectInfo rewrites the headers and metadata (by copying the object onto itself) and the tags.
func (f *FS) SetObjectInfo(p string, in domain.S3ObjectEdit) error {
	b, key, err := f.object(p)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Minute)
	defer cancel()
	o, err := f.c.StatObject(ctx, b, key, minio.StatObjectOptions{})
	if err != nil {
		return friendly(err)
	}
	meta := map[string]string{}
	for k, v := range in.Metadata {
		k = strings.TrimSpace(strings.ToLower(k))
		if k == "" {
			continue
		}
		meta["x-amz-meta-"+k] = v
	}
	if in.ContentType != "" {
		meta["Content-Type"] = in.ContentType
	}
	if in.CacheControl != "" {
		meta["Cache-Control"] = in.CacheControl
	}
	dst := minio.CopyDestOptions{Bucket: b, Object: key, UserMetadata: meta, ReplaceMetadata: true}
	src := minio.CopySrcOptions{Bucket: b, Object: key, MatchETag: o.ETag}
	if o.Size > 5<<30 {
		_, err = f.c.ComposeObject(ctx, dst, src)
	} else {
		_, err = f.c.CopyObject(ctx, dst, src)
	}
	if err != nil {
		return friendly(err)
	}
	if len(in.Tags) == 0 {
		err = f.c.RemoveObjectTagging(ctx, b, key, minio.RemoveObjectTaggingOptions{})
		if r := minio.ToErrorResponse(err); err != nil && (r.Code == "NotImplemented" || r.StatusCode == http.StatusNotImplemented) {
			return nil
		}
		return friendly(err)
	}
	t, err := tags.MapToObjectTags(in.Tags)
	if err != nil {
		return err
	}
	return friendly(f.c.PutObjectTagging(ctx, b, key, t, minio.PutObjectTaggingOptions{}))
}

// Versions lists the versions (and delete markers) of an object, the newest first.
func (f *FS) Versions(p string) ([]domain.S3Version, error) {
	b, key, err := f.object(p)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	out := []domain.S3Version{}
	for o := range f.c.ListObjects(ctx, b, minio.ListObjectsOptions{Prefix: key, WithVersions: true}) {
		if o.Err != nil {
			return nil, friendly(o.Err)
		}
		if o.Key != key {
			continue
		}
		out = append(out, domain.S3Version{VersionID: o.VersionID, Size: o.Size, ModTime: o.LastModified, ETag: o.ETag, IsLatest: o.IsLatest, DeleteMarker: o.IsDeleteMarker})
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].ModTime.After(out[j].ModTime) })
	return out, nil
}

// RestoreVersion makes an older version the current one, by copying it on top (the versions in between are kept).
func (f *FS) RestoreVersion(p, versionID string) error {
	b, key, err := f.object(p)
	if err != nil {
		return err
	}
	if versionID == "" {
		return errors.New("choose a version")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Minute)
	defer cancel()
	src := minio.CopySrcOptions{Bucket: b, Object: key, VersionID: versionID}
	sctx, scancel := ctxOp()
	o, err := f.c.StatObject(sctx, b, key, minio.StatObjectOptions{VersionID: versionID})
	scancel()
	if err != nil {
		return friendly(err)
	}
	return f.copyFrom(ctx, src, minio.CopyDestOptions{Bucket: b, Object: key}, o.Size)
}

func (f *FS) copyFrom(ctx context.Context, src minio.CopySrcOptions, dst minio.CopyDestOptions, size int64) error {
	var err error
	if size > 5<<30 {
		_, err = f.c.ComposeObject(ctx, dst, src)
	} else {
		_, err = f.c.CopyObject(ctx, dst, src)
	}
	return friendly(err)
}

// DeleteVersion deletes one version for good (or a delete marker, which brings the object back).
func (f *FS) DeleteVersion(p, versionID string) error {
	b, key, err := f.object(p)
	if err != nil {
		return err
	}
	if versionID == "" {
		return errors.New("choose a version")
	}
	ctx, cancel := ctxOp()
	defer cancel()
	return friendly(f.c.RemoveObject(ctx, b, key, minio.RemoveObjectOptions{VersionID: versionID}))
}

// BucketInfo reads where a bucket is, whether it keeps versions, and its policy, lifecycle and CORS rules. A rule the key
// may not read is left empty rather than failing the whole dialog.
func (f *FS) BucketInfo(bucket string) (domain.S3BucketInfo, error) {
	if bucket == "" {
		return domain.S3BucketInfo{}, errors.New("choose a bucket")
	}
	if err := f.bucketAllowed(bucket); err != nil {
		return domain.S3BucketInfo{}, err
	}
	ctx, cancel := ctxOp()
	defer cancel()
	out := domain.S3BucketInfo{Name: bucket, Objects: -1}
	if r, err := f.c.GetBucketLocation(ctx, bucket); err == nil {
		out.Region = r
	} else if minio.ToErrorResponse(err).Code == "NoSuchBucket" {
		return out, friendly(err)
	}
	if v, err := f.c.GetBucketVersioning(ctx, bucket); err == nil {
		out.Versioning = v.Status
	}
	if p, err := f.c.GetBucketPolicy(ctx, bucket); err == nil && isPolicy(p) { // some S3-compatible services answer ?policy with something else
		out.Policy = indentJSON(p)
		out.Public = policyIsPublic(p)
	}
	if l, err := f.c.GetBucketLifecycle(ctx, bucket); err == nil && l != nil && !l.Empty() {
		if b, err := xml.MarshalIndent(l, "", "  "); err == nil {
			out.Lifecycle = string(b)
		}
	}
	if c, err := f.c.GetBucketCors(ctx, bucket); err == nil && c != nil && len(c.CORSRules) > 0 {
		if b, err := xml.MarshalIndent(c, "", "  "); err == nil {
			out.CORS = string(b)
		}
	}
	return out, nil
}

// SetVersioning turns keeping versions on, or suspends it (S3 cannot turn it off once it was on).
func (f *FS) SetVersioning(bucket string, on bool) error {
	if err := f.bucketAllowed(bucket); err != nil {
		return err
	}
	ctx, cancel := ctxOp()
	defer cancel()
	if on {
		return friendly(f.c.EnableVersioning(ctx, bucket))
	}
	return friendly(f.c.SuspendVersioning(ctx, bucket))
}

// isPolicy reports whether s is a policy document: a JSON object with a Statement.
func isPolicy(s string) bool {
	var doc map[string]json.RawMessage
	if json.Unmarshal([]byte(s), &doc) != nil {
		return false
	}
	_, ok := doc["Statement"]
	return ok
}

func indentJSON(s string) string {
	var v any
	if json.Unmarshal([]byte(s), &v) != nil {
		return s
	}
	b, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return s
	}
	return string(b)
}

// policyIsPublic reports whether a bucket policy allows something to everyone: a statement with Effect Allow and a Principal
// of "*" (or {"AWS": "*"}) and no Condition that could narrow it down.
func policyIsPublic(p string) bool {
	var doc struct {
		Statement json.RawMessage `json:"Statement"`
	}
	if json.Unmarshal([]byte(p), &doc) != nil {
		return false
	}
	type stmt struct {
		Effect    string          `json:"Effect"`
		Principal json.RawMessage `json:"Principal"`
		Condition json.RawMessage `json:"Condition"`
	}
	var list []stmt
	if json.Unmarshal(doc.Statement, &list) != nil {
		var one stmt
		if json.Unmarshal(doc.Statement, &one) != nil {
			return false
		}
		list = []stmt{one}
	}
	for _, s := range list {
		if !strings.EqualFold(s.Effect, "Allow") || len(s.Condition) > 0 {
			continue
		}
		if star(s.Principal) {
			return true
		}
	}
	return false
}

func star(raw json.RawMessage) bool {
	var s string
	if json.Unmarshal(raw, &s) == nil {
		return s == "*"
	}
	var m map[string]json.RawMessage
	if json.Unmarshal(raw, &m) != nil {
		return false
	}
	for _, v := range m {
		if star(v) {
			return true
		}
		var arr []string
		if json.Unmarshal(v, &arr) == nil {
			for _, a := range arr {
				if a == "*" {
					return true
				}
			}
		}
	}
	return false
}

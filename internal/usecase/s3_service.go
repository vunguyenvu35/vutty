package usecase

import (
	"context"
	"errors"
	"fmt"
	"net"
	"path"
	"strings"
	"time"

	"vutty/internal/domain"
)

const s3Prefix = "s3:"

// S3ID is the id that opens a saved S3 storage in the file screen.
func S3ID(connID string) string { return s3Prefix + connID }

// S3Config is how to reach an S3 storage: the endpoint and keys, and how to dial (Dial is nil for a direct connection).
type S3Config struct {
	Endpoint, Region, AccessKey, SecretKey, Profile string
	Buckets                                         []string // the only buckets shown; empty shows all the key can list
	Insecure, PathStyle                             bool
	Dial                                            func(ctx context.Context, network, addr string) (net.Conn, error)
	// StateDir is where unfinished multipart uploads are remembered, so they continue after a restart.
	StateDir string
}

// S3FS is an S3 storage: a RemoteFS (paths are /bucket/key), plus what only S3 has.
type S3FS interface {
	RemoteFS
	Ping() error
	Presign(path string, expires time.Duration) (string, error)
	ObjectInfo(path string) (domain.S3ObjectInfo, error)
	SetObjectInfo(path string, in domain.S3ObjectEdit) error
	Versions(path string) ([]domain.S3Version, error)
	RestoreVersion(path, versionID string) error
	DeleteVersion(path, versionID string) error
	BucketInfo(bucket string) (domain.S3BucketInfo, error)
	SetVersioning(bucket string, on bool) error
}

// S3Opener connects to an S3 storage and checks the keys work.
type S3Opener func(cfg S3Config) (S3FS, error)

// errReadOnly is what a read-only storage answers to anything that would change it.
var errReadOnly = errors.New("this storage is read-only: edit the connection to allow changes")

// guardedFS wraps a storage: when read-only it refuses every change, and it writes deletes and renames to the activity log.
type guardedFS struct {
	S3FS
	readOnly bool
	log      func(msg string, ok bool)
}

func (g guardedFS) check() error {
	if g.readOnly {
		return errReadOnly
	}
	return nil
}

func (g guardedFS) Mkdir(p string) error {
	if err := g.check(); err != nil {
		return err
	}
	return g.S3FS.Mkdir(p)
}

func (g guardedFS) Chmod(p string, m uint32) error {
	if err := g.check(); err != nil {
		return err
	}
	return g.S3FS.Chmod(p, m)
}

func (g guardedFS) Rename(a, b string) error {
	if err := g.check(); err != nil {
		return err
	}
	err := g.S3FS.Rename(a, b)
	g.log(fmt.Sprintf("Renamed %s to %s", a, b)+errSuffix(err), err == nil)
	return err
}

func (g guardedFS) Remove(p string, recursive bool) error {
	if err := g.check(); err != nil {
		return err
	}
	err := g.S3FS.Remove(p, recursive)
	g.log("Deleted "+p+errSuffix(err), err == nil)
	return err
}

func (g guardedFS) Upload(ctx context.Context, local, remote string, overwrite bool, progress func(done, total int64)) error {
	if err := g.check(); err != nil {
		return err
	}
	return g.S3FS.Upload(ctx, local, remote, overwrite, progress)
}

func errSuffix(err error) string {
	if err == nil {
		return ""
	}
	return ": " + err.Error()
}

// s3Config reads the connection and its secret key from the vault.
func (c *Core) s3Config(x domain.S3Conn) (S3Config, error) {
	cfg := S3Config{Endpoint: x.Endpoint, Region: x.Region, AccessKey: x.AccessKey, Profile: x.Profile, Buckets: domain.S3Buckets(x.Bucket),
		Insecure: x.Insecure, PathStyle: x.PathStyle, StateDir: c.DataDir}
	if x.Profile == "" && x.SecretRef != "" {
		b, err := c.Vault.GetSecret(x.SecretRef)
		if err != nil {
			return S3Config{}, vaultErr(err)
		}
		cfg.SecretKey = string(b)
	}
	return cfg, nil
}

// openS3 is Open for a saved S3 storage: the same file session as SFTP, with no SSH connection under it (unless the storage is
// reached through a host, whose SSH connection then carries every request).
func (s *SftpService) openS3(id, promptKey string) (SftpInfo, error) {
	if s.c.OpenS3 == nil {
		return SftpInfo{}, errors.New("S3 is not available in this build")
	}
	x, err := s.c.Store.GetS3Conn(strings.TrimPrefix(id, s3Prefix))
	if err != nil {
		return SftpInfo{}, err
	}
	hostID := s3Prefix + x.ID
	cfg, err := s.c.s3Config(x)
	if err != nil {
		return SftpInfo{}, err
	}
	sess := &sftpSession{hostID: hostID, label: x.Label, stop: make(chan struct{}), kind: "s3", readOnly: x.ReadOnly}
	if x.ViaHostID != "" {
		if strings.TrimSpace(promptKey) == "" {
			return SftpInfo{}, errors.New("a prompt key is required")
		}
		cl, _, err := s.c.connect(x.ViaHostID, promptKey, make(chan struct{}))
		if err != nil {
			s.c.record(domain.ActSFTP, hostID, x.Label, "S3 connection failed: "+err.Error(), false)
			return SftpInfo{}, err
		}
		sess.client = cl
		cfg.Dial = func(ctx context.Context, network, addr string) (net.Conn, error) {
			return cl.DialContext(ctx, network, addr)
		}
	}
	fs, err := s.c.OpenS3(cfg)
	if err != nil {
		if sess.client != nil {
			_ = sess.client.Close()
		}
		s.c.record(domain.ActSFTP, hostID, x.Label, "S3 connection failed: "+err.Error(), false)
		return SftpInfo{}, err
	}
	g := guardedFS{S3FS: fs, readOnly: x.ReadOnly, log: func(msg string, ok bool) { s.c.record(domain.ActSFTP, hostID, x.Label, msg, ok) }}
	sess.fs, sess.s3 = g, g
	home, err := fs.Home()
	if err != nil {
		sess.close0()
		return SftpInfo{}, err
	}
	sid := domain.NewID()
	sess.q = newTransferQueue(s, sid, sess)
	sess.edits = newEditWatches(s, sid, sess)
	s.c.record(domain.ActSFTP, hostID, x.Label, "S3 storage opened", true)
	s.mu.Lock()
	s.sessions[sid] = sess
	s.mu.Unlock()
	go s.pingFTP(sid, sess, fs, 60*time.Second)
	return SftpInfo{SID: sid, Home: home, Host: x.Label, Kind: "s3", ReadOnly: x.ReadOnly}, nil
}

// close0 releases what openS3 took before the session was complete (it has no queue yet).
func (x *sftpSession) close0() {
	if x.fs != nil {
		_ = x.fs.Close()
	}
	if x.client != nil {
		_ = x.client.Close()
	}
}

func (s *SftpService) s3(sid string, write bool) (*sftpSession, error) {
	x, err := s.get(sid)
	if err != nil {
		return nil, err
	}
	if x.s3 == nil {
		return nil, errors.New("this is not an S3 storage")
	}
	if write && x.readOnly {
		return nil, errReadOnly
	}
	return x, nil
}

// S3Presign makes a link that downloads an object without any key, for the given number of seconds (one minute to seven days).
func (s *SftpService) S3Presign(sid, p string, seconds int) (string, error) {
	x, err := s.s3(sid, false)
	if err != nil {
		return "", err
	}
	if seconds < 60 {
		return "", errors.New("a link lasts at least one minute")
	}
	u, err := x.s3.Presign(p, time.Duration(seconds)*time.Second)
	if err == nil {
		s.c.record(domain.ActSFTP, x.hostID, x.label, fmt.Sprintf("Made a share link to %s, valid for %s", p, time.Duration(seconds)*time.Second), true)
	}
	return u, err
}

// S3ObjectInfo reads the headers, metadata and tags of an object.
func (s *SftpService) S3ObjectInfo(sid, p string) (domain.S3ObjectInfo, error) {
	x, err := s.s3(sid, false)
	if err != nil {
		return domain.S3ObjectInfo{}, err
	}
	return x.s3.ObjectInfo(p)
}

// S3SetObjectInfo changes the headers, metadata and tags of an object.
func (s *SftpService) S3SetObjectInfo(sid, p string, in domain.S3ObjectEdit) error {
	x, err := s.s3(sid, true)
	if err != nil {
		return err
	}
	if len(in.Tags) > 10 {
		return errors.New("an object can have at most 10 tags")
	}
	err = x.s3.SetObjectInfo(p, in)
	s.c.record(domain.ActSFTP, x.hostID, x.label, "Changed the properties of "+p+errSuffix(err), err == nil)
	return err
}

// S3Versions lists the versions of an object, the newest first.
func (s *SftpService) S3Versions(sid, p string) ([]domain.S3Version, error) {
	x, err := s.s3(sid, false)
	if err != nil {
		return nil, err
	}
	return x.s3.Versions(p)
}

// S3RestoreVersion makes an older version of an object the current one.
func (s *SftpService) S3RestoreVersion(sid, p, versionID string) error {
	x, err := s.s3(sid, true)
	if err != nil {
		return err
	}
	err = x.s3.RestoreVersion(p, versionID)
	s.c.record(domain.ActSFTP, x.hostID, x.label, "Restored version "+versionID+" of "+p+errSuffix(err), err == nil)
	return err
}

// S3DeleteVersion deletes one version of an object for good.
func (s *SftpService) S3DeleteVersion(sid, p, versionID string) error {
	x, err := s.s3(sid, true)
	if err != nil {
		return err
	}
	err = x.s3.DeleteVersion(p, versionID)
	s.c.record(domain.ActSFTP, x.hostID, x.label, "Deleted version "+versionID+" of "+p+errSuffix(err), err == nil)
	return err
}

// S3BucketInfo reads the region, versioning and rules of the bucket a path is in.
func (s *SftpService) S3BucketInfo(sid, p string) (domain.S3BucketInfo, error) {
	x, err := s.s3(sid, false)
	if err != nil {
		return domain.S3BucketInfo{}, err
	}
	return x.s3.BucketInfo(bucketOf(p))
}

// S3SetVersioning turns keeping versions on, or suspends it, for the bucket a path is in.
func (s *SftpService) S3SetVersioning(sid, p string, on bool) error {
	x, err := s.s3(sid, true)
	if err != nil {
		return err
	}
	b := bucketOf(p)
	err = x.s3.SetVersioning(b, on)
	state := "suspended"
	if on {
		state = "enabled"
	}
	s.c.record(domain.ActSFTP, x.hostID, x.label, "Versioning "+state+" on bucket "+b+errSuffix(err), err == nil)
	return err
}

// bucketOf returns the bucket of /bucket/key ("" for "/").
func bucketOf(p string) string {
	p = strings.TrimPrefix(path.Clean("/"+p), "/")
	if i := strings.IndexByte(p, '/'); i >= 0 {
		return p[:i]
	}
	return p
}

// ---- saved storages ----

// S3ConnService keeps the saved S3 storages. The secret key is a secret of the vault and never goes back to the interface.
type S3ConnService struct{ c *Core }

func NewS3ConnService(c *Core) *S3ConnService { return &S3ConnService{c: c} }

// S3ConnInput is a storage to add or update. SecretKey is written to the vault; an empty one, on Update, keeps the saved key.
type S3ConnInput struct {
	Label     string     `json:"label"`
	GroupID   string     `json:"group_id"`
	Env       domain.Env `json:"env"`
	Provider  string     `json:"provider"`
	Endpoint  string     `json:"endpoint"`
	Region    string     `json:"region"`
	AccessKey string     `json:"access_key"`
	SecretKey string     `json:"secret_key"`
	Profile   string     `json:"profile"`
	Insecure  bool       `json:"insecure"`
	PathStyle bool       `json:"path_style"`
	Bucket    string     `json:"bucket"`
	ViaHostID string     `json:"via_host_id"`
	ReadOnly  bool       `json:"read_only"`
}

func (in S3ConnInput) apply(x *domain.S3Conn) {
	x.Label, x.GroupID, x.Env, x.Provider = in.Label, in.GroupID, in.Env, in.Provider
	x.Endpoint, x.Region, x.AccessKey, x.Profile = in.Endpoint, in.Region, in.AccessKey, in.Profile
	x.Insecure, x.PathStyle, x.Bucket, x.ViaHostID, x.ReadOnly = in.Insecure, in.PathStyle, in.Bucket, in.ViaHostID, in.ReadOnly
}

func (s *S3ConnService) check(x *domain.S3Conn, secretGiven bool) error {
	if err := domain.NormalizeS3Conn(x); err != nil {
		return err
	}
	if x.ViaHostID != "" {
		if _, err := s.c.Store.GetHost(x.ViaHostID); err != nil {
			return errors.New("the host to go through no longer exists")
		}
	}
	if x.Profile == "" && x.AccessKey == "" {
		return errors.New("enter the access key, or the name of a profile of ~/.aws/credentials")
	}
	if x.Profile == "" && x.SecretRef == "" && !secretGiven {
		return errors.New("enter the secret key")
	}
	return nil
}

func (s *S3ConnService) List() []domain.S3Conn { return s.c.Store.ListS3Conns() }

// Add saves a storage; its secret key goes into the vault.
func (s *S3ConnService) Add(in S3ConnInput) (domain.S3Conn, error) {
	var x domain.S3Conn
	in.apply(&x)
	if err := s.check(&x, in.SecretKey != ""); err != nil {
		return domain.S3Conn{}, err
	}
	if in.SecretKey != "" && x.Profile == "" {
		ref, err := s.c.Vault.AddSecret(domain.SecretPassword, []byte(in.SecretKey))
		if err != nil {
			return domain.S3Conn{}, vaultErr(err)
		}
		x.SecretRef = ref
	}
	out, err := s.c.Store.SaveS3Conn(x)
	if err != nil {
		if x.SecretRef != "" {
			_ = s.c.Vault.DeleteSecret(x.SecretRef)
		}
		return domain.S3Conn{}, err
	}
	s.c.record(domain.ActConnect, s3Prefix+out.ID, out.Label, "S3 storage added", true)
	return out, nil
}

// Update changes a storage. A non-empty secret key replaces the saved one; an empty one keeps it. Switching to a profile
// drops the saved key.
func (s *S3ConnService) Update(id string, in S3ConnInput) (domain.S3Conn, error) {
	cur, err := s.c.Store.GetS3Conn(id)
	if err != nil {
		return domain.S3Conn{}, err
	}
	in.apply(&cur)
	if err := s.check(&cur, in.SecretKey != ""); err != nil {
		return domain.S3Conn{}, err
	}
	switch {
	case cur.Profile != "" && cur.SecretRef != "":
		_ = s.c.Vault.DeleteSecret(cur.SecretRef)
		cur.SecretRef = ""
	case cur.Profile == "" && in.SecretKey != "" && cur.SecretRef != "":
		if err := s.c.Vault.PutSecret(cur.SecretRef, domain.SecretPassword, []byte(in.SecretKey)); err != nil {
			return domain.S3Conn{}, vaultErr(err)
		}
	case cur.Profile == "" && in.SecretKey != "":
		ref, err := s.c.Vault.AddSecret(domain.SecretPassword, []byte(in.SecretKey))
		if err != nil {
			return domain.S3Conn{}, vaultErr(err)
		}
		cur.SecretRef = ref
	}
	return s.c.Store.SaveS3Conn(cur)
}

// Delete removes a storage and its secret key.
func (s *S3ConnService) Delete(id string) error {
	cur, err := s.c.Store.GetS3Conn(id)
	if err != nil {
		return err
	}
	if err := s.c.Store.DeleteS3Conn(id); err != nil {
		return err
	}
	if cur.SecretRef != "" {
		_ = s.c.Vault.DeleteSecret(cur.SecretRef)
	}
	s.c.record(domain.ActConnect, s3Prefix+cur.ID, cur.Label, "S3 storage removed", true)
	return nil
}

// S3TestResult is what "Test connection" found: the buckets the keys can see (or the one bucket the connection is limited to).
type S3TestResult struct {
	Buckets []string `json:"buckets"`
}

// Test connects with what the form holds, without saving it. id is the storage being edited ("" for a new one): an empty
// secret key then means the saved one. A storage reached through a host cannot be tested from the form.
func (s *S3ConnService) Test(id string, in S3ConnInput) (S3TestResult, error) {
	if s.c.OpenS3 == nil {
		return S3TestResult{}, errors.New("S3 is not available in this build")
	}
	var x domain.S3Conn
	if id != "" {
		cur, err := s.c.Store.GetS3Conn(id)
		if err != nil {
			return S3TestResult{}, err
		}
		x = cur
	}
	in.apply(&x)
	if err := s.check(&x, in.SecretKey != ""); err != nil {
		return S3TestResult{}, err
	}
	if x.ViaHostID != "" {
		return S3TestResult{}, errors.New("a storage reached through a host is tested when it is opened")
	}
	cfg, err := s.c.s3Config(x)
	if err != nil {
		return S3TestResult{}, err
	}
	if in.SecretKey != "" {
		cfg.SecretKey = in.SecretKey
	}
	cfg.StateDir = ""
	fs, err := s.c.OpenS3(cfg)
	if err != nil {
		return S3TestResult{}, err
	}
	defer fs.Close()
	home, _ := fs.Home()
	es, err := fs.List(home)
	if err != nil {
		return S3TestResult{}, err
	}
	out := S3TestResult{Buckets: []string{}}
	if home != "/" {
		out.Buckets = append(out.Buckets, strings.TrimPrefix(home, "/"))
		return out, nil
	}
	// several buckets given: List("/") gives them back as they were entered
	for _, e := range es {
		out.Buckets = append(out.Buckets, e.Name)
	}
	return out, nil
}

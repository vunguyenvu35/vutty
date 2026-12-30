// Package store persists non-secret configuration (hosts.json) with atomic writes.
package store

import (
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"vutty/internal/domain"
)

const dataVersion = 1

var ErrNotFound = domain.ErrNotFound

// Store is a goroutine-safe in-memory model persisted through a Persister. Deletes are tombstones.
type Store struct {
	mu   sync.RWMutex
	p    Persister
	data domain.Data
	now  func() time.Time
}

// Open loads hosts.json from dir (JSON file persistence), creating an empty store if absent.
func Open(dir string) (*Store, error) {
	return OpenWith(JSONFile{Path: filepath.Join(dir, "hosts.json")})
}

// OpenWith builds a store on any Persister (JSON file, SQLite, ...).
func OpenWith(p Persister) (*Store, error) {
	s := &Store{p: p, now: func() time.Time { return time.Now().UTC() }}
	s.data.Version = dataVersion
	d, found, err := p.Load()
	if err != nil {
		return nil, err
	}
	if found {
		s.data = d
		if s.data.Version == 0 {
			s.data.Version = dataVersion
		}
		// data from before each page had groups of its own
		if domain.SeparateGroups(&s.data, s.now()) {
			if err := s.flush(); err != nil {
				return nil, err
			}
		}
	}
	return s, nil
}

// SetClock overrides the time source (tests).
func (s *Store) SetClock(f func() time.Time) { s.now = f }

func (s *Store) flush() error { return s.p.Save(s.data) }

// Snapshot returns a deep copy of all data including tombstones (used by sync/export).
func (s *Store) Snapshot() domain.Data {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return clone(s.data)
}

// Replace overwrites all data (used by sync and backup restore).
func (s *Store) Replace(d domain.Data) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	d.Version = dataVersion
	s.data = clone(d)
	domain.SeparateGroups(&s.data, s.now()) // a sync or a backup from a version where the pages shared their groups
	return s.flush()
}

func clone(d domain.Data) domain.Data {
	b, _ := json.Marshal(d)
	var out domain.Data
	_ = json.Unmarshal(b, &out)
	return out
}

func (s *Store) touch(m *domain.Meta) {
	if m.ID == "" {
		m.ID = domain.NewID()
	}
	m.UpdatedAt = s.now()
	m.DeletedAt = nil
}

// ---- Groups ----

func (s *Store) ListGroups() []domain.Group {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := []domain.Group{}
	for _, g := range s.data.Groups {
		if !g.Deleted() {
			out = append(out, g)
		}
	}
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].SortOrder != out[j].SortOrder {
			return out[i].SortOrder < out[j].SortOrder
		}
		return strings.ToLower(out[i].Name) < strings.ToLower(out[j].Name)
	})
	return out
}

func (s *Store) SaveGroup(g domain.Group) (domain.Group, error) {
	if strings.TrimSpace(g.Name) == "" {
		return g, errors.New("group name is required")
	}
	if !g.Kind.Valid() {
		return g, fmt.Errorf("unknown group kind %q", g.Kind)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if i := s.groupIdx(g.ID); g.ID != "" && i >= 0 {
		g.Kind = s.data.Groups[i].Kind // a group stays on the page it was made on
	}
	if g.ParentID != "" {
		if g.ParentID == g.ID {
			return g, errors.New("group cannot be its own parent")
		}
		pi := s.groupIdx(g.ParentID)
		if pi < 0 {
			return g, fmt.Errorf("parent group: %w", ErrNotFound)
		}
		if s.data.Groups[pi].Kind != g.Kind {
			return g, fmt.Errorf("parent group: %w", domain.ErrGroupKind(g.Kind, s.data.Groups[pi].Kind))
		}
		// reject cycles
		for p, n := g.ParentID, 0; p != "" && n < 64; n++ {
			if p == g.ID {
				return g, errors.New("group parent would create a cycle")
			}
			i := s.groupIdx(p)
			if i < 0 {
				break
			}
			p = s.data.Groups[i].ParentID
		}
	}
	s.touch(&g.Meta)
	if i := s.groupIdx(g.ID); i >= 0 {
		s.data.Groups[i] = g
	} else {
		s.data.Groups = append(s.data.Groups, g)
	}
	return g, s.flush()
}

func (s *Store) groupIdx(id string) int {
	for i, g := range s.data.Groups {
		if g.ID == id && !g.Deleted() {
			return i
		}
	}
	return -1
}

// checkGroup says whether gid ("" is no group) is a live group of kind k.
func (s *Store) checkGroup(gid string, k domain.GroupKind) error {
	if gid == "" {
		return nil
	}
	i := s.groupIdx(gid)
	if i < 0 {
		return fmt.Errorf("group: %w", ErrNotFound)
	}
	if got := s.data.Groups[i].Kind; got != k {
		return domain.ErrGroupKind(k, got)
	}
	return nil
}

// DeleteGroup tombstones the group together with its child groups. The hosts in a group of the Hosts page are deleted with
// it; the clusters, Redis connections and S3 storages in a group of their page are kept, out of any group.
func (s *Store) DeleteGroup(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	i := s.groupIdx(id)
	if i < 0 {
		return ErrNotFound
	}
	now := s.now()
	gone := map[string]bool{id: true} // the group and all groups below it
	for grew := true; grew; {
		grew = false
		for _, g := range s.data.Groups {
			if !g.Deleted() && !gone[g.ID] && gone[g.ParentID] {
				gone[g.ID] = true
				grew = true
			}
		}
	}
	for j := range s.data.Groups {
		if gone[s.data.Groups[j].ID] && !s.data.Groups[j].Deleted() {
			s.data.Groups[j].DeletedAt = &now
			s.data.Groups[j].UpdatedAt = now
		}
	}
	for j := range s.data.Hosts {
		if gone[s.data.Hosts[j].GroupID] && !s.data.Hosts[j].Deleted() {
			s.deleteHostLocked(j, now)
		}
	}
	for j := range s.data.Clusters {
		if x := &s.data.Clusters[j]; gone[x.GroupID] && !x.Deleted() {
			x.GroupID, x.UpdatedAt = "", now
		}
	}
	for j := range s.data.RedisConns {
		if x := &s.data.RedisConns[j]; gone[x.GroupID] && !x.Deleted() {
			x.GroupID, x.UpdatedAt = "", now
		}
	}
	for j := range s.data.S3Conns {
		if x := &s.data.S3Conns[j]; gone[x.GroupID] && !x.Deleted() {
			x.GroupID, x.UpdatedAt = "", now
		}
	}
	return s.flush()
}

// ---- Hosts ----

func (s *Store) hostIdx(id string) int {
	for i, h := range s.data.Hosts {
		if h.ID == id && !h.Deleted() {
			return i
		}
	}
	return -1
}

func (s *Store) GetHost(id string) (domain.Host, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	if i := s.hostIdx(id); i >= 0 {
		return s.data.Hosts[i], nil
	}
	return domain.Host{}, ErrNotFound
}

func (s *Store) ListHosts(f domain.HostFilter) []domain.Host {
	s.mu.RLock()
	defer s.mu.RUnlock()
	q := strings.ToLower(strings.TrimSpace(f.Query))
	out := []domain.Host{}
	for _, h := range s.data.Hosts {
		if h.Deleted() {
			continue
		}
		if f.GroupID != "" && h.GroupID != f.GroupID {
			continue
		}
		if f.Env != "" && h.Env != f.Env {
			continue
		}
		if f.Tag != "" && !contains(h.Tags, f.Tag) {
			continue
		}
		if q != "" {
			hay := strings.ToLower(h.Label + " " + h.Hostname + " " + h.Username + " " + strings.Join(h.Tags, " "))
			if !strings.Contains(hay, q) {
				continue
			}
		}
		out = append(out, h)
	}
	sort.SliceStable(out, func(i, j int) bool {
		return strings.ToLower(out[i].Label) < strings.ToLower(out[j].Label)
	})
	return out
}

func contains(xs []string, v string) bool {
	for _, x := range xs {
		if strings.EqualFold(x, v) {
			return true
		}
	}
	return false
}

const MaxJumpDepth = domain.MaxJumpDepth

func (s *Store) SaveHost(h domain.Host) (domain.Host, error) {
	if err := domain.NormalizeHost(&h); err != nil {
		return h, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.checkGroup(h.GroupID, domain.GroupHosts); err != nil {
		return h, err
	}
	if h.IdentityID != "" && s.identIdx(h.IdentityID) < 0 {
		return h, fmt.Errorf("identity: %w", ErrNotFound)
	}
	if h.JumpHostID != "" {
		if err := s.checkJump(h.ID, h.JumpHostID); err != nil {
			return h, err
		}
	}
	existing := s.hostIdx(h.ID)
	s.touch(&h.Meta)
	if existing >= 0 {
		h.CreatedAt = s.data.Hosts[existing].CreatedAt
		if h.OS == "" {
			h.OS = s.data.Hosts[existing].OS // the edit form does not know it
		}
		s.data.Hosts[existing] = h
	} else {
		h.CreatedAt = h.UpdatedAt
		s.data.Hosts = append(s.data.Hosts, h)
	}
	return h, s.flush()
}

// SetHostOS records the server type learned on a connection, without touching anything else.
func (s *Store) SetHostOS(id, osName string) error {
	if osName != "" && !domain.KnownOS[osName] {
		return fmt.Errorf("invalid os %q", osName)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	i := s.hostIdx(id)
	if i < 0 || s.data.Hosts[i].DeletedAt != nil {
		return ErrNotFound
	}
	if s.data.Hosts[i].OS == osName {
		return nil
	}
	h := s.data.Hosts[i]
	h.OS = osName
	s.touch(&h.Meta)
	s.data.Hosts[i] = h
	return s.flush()
}

func (s *Store) checkJump(self, jump string) error {
	return domain.CheckJumpChain(self, jump, func(id string) (domain.Host, bool) {
		if i := s.hostIdx(id); i >= 0 {
			return s.data.Hosts[i], true
		}
		return domain.Host{}, false
	})
}

// DeleteHost tombstones the host and its port forwards; hosts jumping through it lose the jump.
func (s *Store) DeleteHost(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	i := s.hostIdx(id)
	if i < 0 {
		return ErrNotFound
	}
	s.deleteHostLocked(i, s.now())
	return s.flush()
}

// deleteHostLocked tombstones the host at index i, lets the hosts that jumped through it connect directly and
// removes its port forwards. The caller holds the lock and flushes.
func (s *Store) deleteHostLocked(i int, now time.Time) {
	id := s.data.Hosts[i].ID
	s.data.Hosts[i].DeletedAt = &now
	s.data.Hosts[i].UpdatedAt = now
	for j := range s.data.Hosts {
		if s.data.Hosts[j].JumpHostID == id && !s.data.Hosts[j].Deleted() {
			s.data.Hosts[j].JumpHostID = ""
			s.data.Hosts[j].UpdatedAt = now
		}
	}
	for j := range s.data.Forwards {
		if s.data.Forwards[j].HostID == id && !s.data.Forwards[j].Deleted() {
			s.data.Forwards[j].DeletedAt = &now
			s.data.Forwards[j].UpdatedAt = now
		}
	}
}

// JumpChain returns the hosts to traverse, outermost jump first, ending with the target.
func (s *Store) JumpChain(hostID string) ([]domain.Host, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	var rev []domain.Host
	for id, n := hostID, 0; id != ""; n++ {
		if n >= MaxJumpDepth {
			return nil, errors.New("jump host chain too deep")
		}
		i := s.hostIdx(id)
		if i < 0 {
			return nil, fmt.Errorf("host %s: %w", id, ErrNotFound)
		}
		rev = append(rev, s.data.Hosts[i])
		id = s.data.Hosts[i].JumpHostID
	}
	out := make([]domain.Host, len(rev))
	for i, h := range rev {
		out[len(rev)-1-i] = h
	}
	return out, nil
}

// ---- Identities ----

func (s *Store) identIdx(id string) int {
	for i, x := range s.data.Identities {
		if x.ID == id && !x.Deleted() {
			return i
		}
	}
	return -1
}

func (s *Store) ListIdentities() []domain.Identity {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := []domain.Identity{}
	for _, x := range s.data.Identities {
		if !x.Deleted() {
			out = append(out, x)
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return strings.ToLower(out[i].Name) < strings.ToLower(out[j].Name) })
	return out
}

func (s *Store) GetIdentity(id string) (domain.Identity, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	if i := s.identIdx(id); i >= 0 {
		return s.data.Identities[i], nil
	}
	return domain.Identity{}, ErrNotFound
}

func (s *Store) SaveIdentity(x domain.Identity) (domain.Identity, error) {
	if strings.TrimSpace(x.Name) == "" {
		return x, errors.New("identity name is required")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.touch(&x.Meta)
	if i := s.identIdx(x.ID); i >= 0 {
		s.data.Identities[i] = x
	} else {
		s.data.Identities = append(s.data.Identities, x)
	}
	return x, s.flush()
}

func (s *Store) DeleteIdentity(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	i := s.identIdx(id)
	if i < 0 {
		return ErrNotFound
	}
	for _, h := range s.data.Hosts {
		if h.IdentityID == id && !h.Deleted() {
			return fmt.Errorf("identity is used by host %q", h.Label)
		}
	}
	now := s.now()
	s.data.Identities[i].DeletedAt = &now
	s.data.Identities[i].UpdatedAt = now
	return s.flush()
}

// ---- Port forwards ----

func (s *Store) fwdIdx(id string) int {
	for i, f := range s.data.Forwards {
		if f.ID == id && !f.Deleted() {
			return i
		}
	}
	return -1
}

func (s *Store) ListForwards(hostID string) []domain.PortForward {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := []domain.PortForward{}
	for _, f := range s.data.Forwards {
		if !f.Deleted() && (hostID == "" || f.HostID == hostID) {
			out = append(out, f)
		}
	}
	return out
}

func (s *Store) GetForward(id string) (domain.PortForward, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	if i := s.fwdIdx(id); i >= 0 {
		return s.data.Forwards[i], nil
	}
	return domain.PortForward{}, ErrNotFound
}

func (s *Store) SaveForward(f domain.PortForward) (domain.PortForward, error) {
	if err := domain.NormalizeForward(&f); err != nil {
		return f, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.hostIdx(f.HostID) < 0 {
		return f, fmt.Errorf("host: %w", ErrNotFound)
	}
	s.touch(&f.Meta)
	if i := s.fwdIdx(f.ID); i >= 0 {
		s.data.Forwards[i] = f
	} else {
		s.data.Forwards = append(s.data.Forwards, f)
	}
	return f, s.flush()
}

func (s *Store) DeleteForward(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	i := s.fwdIdx(id)
	if i < 0 {
		return ErrNotFound
	}
	now := s.now()
	s.data.Forwards[i].DeletedAt = &now
	s.data.Forwards[i].UpdatedAt = now
	return s.flush()
}

// ---- Snippets ----

func (s *Store) snippetIdx(id string) int {
	for i, x := range s.data.Snippets {
		if x.ID == id && !x.Deleted() {
			return i
		}
	}
	return -1
}

func (s *Store) ListSnippets() []domain.Snippet {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := []domain.Snippet{}
	for _, x := range s.data.Snippets {
		if !x.Deleted() {
			out = append(out, x)
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return strings.ToLower(out[i].Label) < strings.ToLower(out[j].Label) })
	return out
}

func (s *Store) SaveSnippet(x domain.Snippet) (domain.Snippet, error) {
	if err := domain.NormalizeSnippet(&x); err != nil {
		return x, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.touch(&x.Meta)
	if i := s.snippetIdx(x.ID); i >= 0 {
		s.data.Snippets[i] = x
	} else {
		s.data.Snippets = append(s.data.Snippets, x)
	}
	return x, s.flush()
}

func (s *Store) DeleteSnippet(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	i := s.snippetIdx(id)
	if i < 0 {
		return ErrNotFound
	}
	now := s.now()
	s.data.Snippets[i].DeletedAt = &now
	s.data.Snippets[i].UpdatedAt = now
	return s.flush()
}

// ---- Clusters ----

func (s *Store) clusterIdx(id string) int {
	for i, x := range s.data.Clusters {
		if x.ID == id && !x.Deleted() {
			return i
		}
	}
	return -1
}

func (s *Store) ListClusters() []domain.Cluster {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := []domain.Cluster{}
	for _, x := range s.data.Clusters {
		if !x.Deleted() {
			out = append(out, x)
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return strings.ToLower(out[i].Label) < strings.ToLower(out[j].Label) })
	return out
}

func (s *Store) GetCluster(id string) (domain.Cluster, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	if i := s.clusterIdx(id); i >= 0 {
		return s.data.Clusters[i], nil
	}
	return domain.Cluster{}, ErrNotFound
}

func (s *Store) SaveCluster(x domain.Cluster) (domain.Cluster, error) {
	if err := domain.NormalizeCluster(&x); err != nil {
		return x, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.checkGroup(x.GroupID, domain.GroupClusters); err != nil {
		return x, err
	}
	if x.CreatedAt.IsZero() {
		x.CreatedAt = s.now()
	}
	s.touch(&x.Meta)
	if i := s.clusterIdx(x.ID); i >= 0 {
		s.data.Clusters[i] = x
	} else {
		s.data.Clusters = append(s.data.Clusters, x)
	}
	return x, s.flush()
}

func (s *Store) DeleteCluster(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	i := s.clusterIdx(id)
	if i < 0 {
		return ErrNotFound
	}
	now := s.now()
	s.data.Clusters[i].DeletedAt = &now
	s.data.Clusters[i].UpdatedAt = now
	return s.flush()
}

func (s *Store) redisConnIdx(id string) int {
	for i, x := range s.data.RedisConns {
		if x.ID == id && !x.Deleted() {
			return i
		}
	}
	return -1
}

func (s *Store) ListRedisConns() []domain.RedisConn {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := []domain.RedisConn{}
	for _, x := range s.data.RedisConns {
		if !x.Deleted() {
			out = append(out, x)
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return strings.ToLower(out[i].Label) < strings.ToLower(out[j].Label) })
	return out
}

func (s *Store) GetRedisConn(id string) (domain.RedisConn, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	if i := s.redisConnIdx(id); i >= 0 {
		return s.data.RedisConns[i], nil
	}
	return domain.RedisConn{}, ErrNotFound
}

func (s *Store) SaveRedisConn(x domain.RedisConn) (domain.RedisConn, error) {
	if err := domain.NormalizeRedisConn(&x); err != nil {
		return x, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.checkGroup(x.GroupID, domain.GroupRedis); err != nil {
		return x, err
	}
	if x.CreatedAt.IsZero() {
		x.CreatedAt = s.now()
	}
	s.touch(&x.Meta)
	if i := s.redisConnIdx(x.ID); i >= 0 {
		s.data.RedisConns[i] = x
	} else {
		s.data.RedisConns = append(s.data.RedisConns, x)
	}
	return x, s.flush()
}

func (s *Store) DeleteRedisConn(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	i := s.redisConnIdx(id)
	if i < 0 {
		return ErrNotFound
	}
	now := s.now()
	s.data.RedisConns[i].DeletedAt = &now
	s.data.RedisConns[i].UpdatedAt = now
	return s.flush()
}

func (s *Store) s3ConnIdx(id string) int {
	for i, x := range s.data.S3Conns {
		if x.ID == id && !x.Deleted() {
			return i
		}
	}
	return -1
}

func (s *Store) ListS3Conns() []domain.S3Conn {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := []domain.S3Conn{}
	for _, x := range s.data.S3Conns {
		if !x.Deleted() {
			out = append(out, x)
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return strings.ToLower(out[i].Label) < strings.ToLower(out[j].Label) })
	return out
}

func (s *Store) GetS3Conn(id string) (domain.S3Conn, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	if i := s.s3ConnIdx(id); i >= 0 {
		return s.data.S3Conns[i], nil
	}
	return domain.S3Conn{}, ErrNotFound
}

func (s *Store) SaveS3Conn(x domain.S3Conn) (domain.S3Conn, error) {
	if err := domain.NormalizeS3Conn(&x); err != nil {
		return x, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.checkGroup(x.GroupID, domain.GroupS3); err != nil {
		return x, err
	}
	if x.CreatedAt.IsZero() {
		x.CreatedAt = s.now()
	}
	s.touch(&x.Meta)
	if i := s.s3ConnIdx(x.ID); i >= 0 {
		s.data.S3Conns[i] = x
	} else {
		s.data.S3Conns = append(s.data.S3Conns, x)
	}
	return x, s.flush()
}

func (s *Store) DeleteS3Conn(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	i := s.s3ConnIdx(id)
	if i < 0 {
		return ErrNotFound
	}
	now := s.now()
	s.data.S3Conns[i].DeletedAt = &now
	s.data.S3Conns[i].UpdatedAt = now
	return s.flush()
}

// ---- Environments ----

// RenameEnv moves every live host, cluster, Redis and S3 connection in the custom environment from to the environment to,
// or takes the environment off them when to is "". Only a custom name can be renamed or removed: the built-in ones are
// not a list the user keeps. Each changed record is touched so the change syncs; everything is written at once.
func (s *Store) RenameEnv(from, to domain.Env) (int, error) {
	if err := domain.NormalizeEnv(&from); err != nil {
		return 0, err
	}
	if from == "" || domain.BuiltinEnv(from) {
		return 0, fmt.Errorf("%q is not a custom environment", string(from))
	}
	if err := domain.NormalizeEnv(&to); err != nil {
		return 0, err
	}
	if to == from {
		return 0, nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	n := 0
	move := func(env *domain.Env, m *domain.Meta) {
		if !m.Deleted() && *env == from {
			*env = to
			s.touch(m)
			n++
		}
	}
	for i := range s.data.Hosts {
		move(&s.data.Hosts[i].Env, &s.data.Hosts[i].Meta)
	}
	for i := range s.data.Clusters {
		move(&s.data.Clusters[i].Env, &s.data.Clusters[i].Meta)
	}
	for i := range s.data.RedisConns {
		move(&s.data.RedisConns[i].Env, &s.data.RedisConns[i].Meta)
	}
	for i := range s.data.S3Conns {
		move(&s.data.S3Conns[i].Env, &s.data.S3Conns[i].Meta)
	}
	if n == 0 {
		return 0, nil
	}
	return n, s.flush()
}

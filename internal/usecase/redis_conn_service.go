package usecase

import (
	"errors"
	"strings"

	"vutty/internal/domain"
)

// RedisConnService keeps the standalone Redis (or Redis Cluster) connections reached directly by address, with no SSH
// host in between — for a managed or cloud Redis. The password, when there is one, is a secret of the vault and never
// goes back to the interface.
type RedisConnService struct {
	c   *Core
	srv *ServerService
}

func NewRedisConnService(c *Core, srv *ServerService) *RedisConnService {
	return &RedisConnService{c: c, srv: srv}
}

// RedisConnInput is a connection to add or update. Password is written to the vault; an empty one, on Update, leaves
// whatever password is already saved as it is (there is no way to clear a saved password back to none, short of
// deleting the connection — the same as how a host's own saved password works).
type RedisConnInput struct {
	Label     string     `json:"label"`
	GroupID   string     `json:"group_id"`
	Env       domain.Env `json:"env"`
	Addresses string     `json:"addresses"`
	Username  string     `json:"username"`
	Password  string     `json:"password"`
	TLS       bool       `json:"tls"`
	DB        int        `json:"db"`
}

func (s *RedisConnService) List() []domain.RedisConn { return s.c.Store.ListRedisConns() }

// Add saves a connection; its password, if any, goes into the vault.
func (s *RedisConnService) Add(in RedisConnInput) (domain.RedisConn, error) {
	x := domain.RedisConn{Label: in.Label, GroupID: in.GroupID, Env: in.Env, Addresses: in.Addresses, Username: in.Username, TLS: in.TLS, DB: in.DB}
	if err := domain.NormalizeRedisConn(&x); err != nil {
		return domain.RedisConn{}, err
	}
	if in.Password != "" {
		ref, err := s.c.Vault.AddSecret(domain.SecretPassword, []byte(in.Password))
		if err != nil {
			return domain.RedisConn{}, err
		}
		x.SecretRef = ref
	}
	rc, err := s.c.Store.SaveRedisConn(x)
	if err != nil {
		if x.SecretRef != "" {
			_ = s.c.Vault.DeleteSecret(x.SecretRef)
		}
		return domain.RedisConn{}, err
	}
	s.c.record(domain.ActConnect, "redisconn:"+rc.ID, rc.Label, "Redis connection added", true)
	return rc, nil
}

// Update changes the name, group, environment, addresses, username, TLS and database index of a connection. A
// non-empty password replaces what is in the vault; an empty one leaves it as it is.
func (s *RedisConnService) Update(id string, in RedisConnInput) (domain.RedisConn, error) {
	cur, err := s.c.Store.GetRedisConn(id)
	if err != nil {
		return domain.RedisConn{}, err
	}
	cur.Label, cur.GroupID, cur.Env = in.Label, in.GroupID, in.Env
	cur.Addresses, cur.Username, cur.TLS, cur.DB = in.Addresses, in.Username, in.TLS, in.DB
	if err := domain.NormalizeRedisConn(&cur); err != nil {
		return domain.RedisConn{}, err
	}
	if in.Password != "" {
		if cur.SecretRef != "" {
			if err := s.c.Vault.PutSecret(cur.SecretRef, domain.SecretPassword, []byte(in.Password)); err != nil {
				return domain.RedisConn{}, err
			}
		} else {
			ref, err := s.c.Vault.AddSecret(domain.SecretPassword, []byte(in.Password))
			if err != nil {
				return domain.RedisConn{}, err
			}
			cur.SecretRef = ref
		}
	}
	return s.c.Store.SaveRedisConn(cur)
}

// Delete removes a connection and its password from the vault.
func (s *RedisConnService) Delete(id string) error {
	cur, err := s.c.Store.GetRedisConn(id)
	if err != nil {
		return err
	}
	if err := s.c.Store.DeleteRedisConn(id); err != nil {
		return err
	}
	if cur.SecretRef != "" {
		_ = s.c.Vault.DeleteSecret(cur.SecretRef)
	}
	s.c.record(domain.ActConnect, "redisconn:"+cur.ID, cur.Label, "Redis connection removed", true)
	return nil
}

// Open starts a Server session on the connection (see ServerService.OpenRedisConn).
func (s *RedisConnService) Open(id string) (RedisConnSession, error) { return s.srv.OpenRedisConn(id) }

// Test dials the first address of in directly, with whatever is typed in the form so far, and reports what it finds —
// without saving anything or keeping the connection open. For "Test connection" on the Add/Edit form.
func (s *RedisConnService) Test(in RedisConnInput) (RedisInfo, error) {
	addr := firstAddress(in.Addresses)
	if addr == "" {
		return RedisInfo{}, errors.New("enter at least one address")
	}
	return s.srv.TestRedisConn(addr, in.Username, in.Password, in.TLS, in.DB)
}

// firstAddress returns the first non-empty host:port of a comma list (Open only ever dials the first; the others, for
// a cluster, are reached once CLUSTER NODES is read).
func firstAddress(addrs string) string {
	for _, a := range strings.Split(addrs, ",") {
		if a = strings.TrimSpace(a); a != "" {
			return a
		}
	}
	return ""
}

// RedisConnSession is what opening a standalone Redis connection answers: a session id every Redis call works with, plus
// what connecting found, so the tab can skip asking for an address and go straight to Overview.
type RedisConnSession struct {
	SID  string    `json:"sid"`
	Info RedisInfo `json:"info"`
}

// OpenRedisConn opens a Server session straight on a standalone Redis connection: its password, if any, is read from
// the vault, and nothing but the initial handshake (INFO) is sent until the tab asks for something.
func (s *ServerService) OpenRedisConn(connID string) (RedisConnSession, error) {
	rc, err := s.c.Store.GetRedisConn(connID)
	if err != nil {
		return RedisConnSession{}, err
	}
	addr := firstAddress(rc.Addresses)
	if addr == "" {
		return RedisConnSession{}, errors.New("this connection has no address")
	}
	password := ""
	if rc.SecretRef != "" {
		data, err := s.c.Vault.GetSecret(rc.SecretRef)
		if err != nil {
			return RedisConnSession{}, err
		}
		password = string(data)
	}
	sess := &serverSession{hostID: "redisconn:" + rc.ID, label: rc.Label, stop: make(chan struct{})}
	info, err := s.connectRedis(sess, nil, addr, rc.Username, password, rc.TLS, rc.DB)
	if err != nil {
		return RedisConnSession{}, err
	}
	sid := domain.NewID()
	s.mu.Lock()
	s.sessions[sid] = sess
	s.mu.Unlock()
	s.c.record(domain.ActConnect, sess.hostID, sess.label, "Redis connection opened", true)
	return RedisConnSession{SID: sid, Info: info}, nil
}

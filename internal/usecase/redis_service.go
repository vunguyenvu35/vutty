package usecase

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"net"
	"strconv"
	"strings"
	"time"

	"github.com/redis/go-redis/v9"

	"vutty/internal/domain"
	"vutty/internal/sshx"
)

// The Redis tab of the Server panel (and the standalone Redis connection, see redis_conn_service.go) speaks the Redis wire
// protocol directly, over a *redis.Client dialed either through the panel's existing SSH connection or straight to the
// address: there is no redis-cli to shell out to and no text to parse, so values are read and written exactly as Redis holds
// them. A session may have at most one Redis connection open at a time (sess.redis); picking a cluster node (redis_cluster.go)
// opens a second, independent session that shares the same dial path but never closes someone else's SSH connection.

// RedisInfo is what connecting (or reconnecting) answers: enough for the tab to draw itself without another round trip.
type RedisInfo struct {
	Mode    string `json:"mode"` // "standalone" or "cluster"
	Version string `json:"version"`
	Role    string `json:"role"`
	DB      int    `json:"db"` // the database this session's connections use
}

// redisState is the Redis connection a session has open, if any.
type redisState struct {
	client   *redis.Client
	mode     string
	address  string
	username string
	password string
	tls      bool
	db       int
}

func (r *redisState) close() {
	if r != nil && r.client != nil {
		_ = r.client.Close()
	}
}

// redisDialer is how a *redis.Client reaches an address: through an SSH connection already open (via, non-nil) or straight
// to it otherwise. One function serves a host's own Redis, a standalone connection, and a cluster node's address, because all
// three are just "dial this address" to the Redis wire protocol.
func redisDialer(via *sshx.Client) func(ctx context.Context, network, addr string) (net.Conn, error) {
	return func(ctx context.Context, network, addr string) (net.Conn, error) {
		if via != nil {
			return via.Dial(network, addr)
		}
		d := net.Dialer{Timeout: 10 * time.Second}
		return d.DialContext(ctx, network, addr)
	}
}

// validRedisAddr checks a host:port a person typed (brackets are accepted around an IPv6 host, as net.SplitHostPort expects).
func validRedisAddr(addr string) (string, error) {
	addr = strings.TrimSpace(addr)
	if addr == "" || len(addr) > 260 {
		return "", errors.New("enter an address (host:port)")
	}
	host, portStr, err := net.SplitHostPort(addr)
	if err != nil || host == "" {
		return "", errors.New("that is not a valid address (host:port)")
	}
	if strings.ContainsAny(host, "\x00\r\n") {
		return "", errors.New("that is not a valid address (host:port)")
	}
	port, err := strconv.Atoi(portStr)
	if err != nil || port < 1 || port > 65535 {
		return "", errors.New("that port is not valid")
	}
	return addr, nil
}

// connectRedis dials address (through via, or straight to it when via is nil), confirms it speaks Redis, and replaces
// whatever Redis connection sess had open. via is never closed here or by sess.close(): it belongs to whoever owns it (the
// host session for its own client, nothing for a standalone or node connection that was only ever given someone else's).
func (s *ServerService) connectRedis(sess *serverSession, via *sshx.Client, address, username, password string, useTLS bool, db int) (RedisInfo, error) {
	addr, err := validRedisAddr(address)
	if err != nil {
		return RedisInfo{}, err
	}
	opts := &redis.Options{
		Addr:        addr,
		Username:    username,
		Password:    password,
		DB:          db,
		Dialer:      redisDialer(via),
		DialTimeout: 10 * time.Second,
		ReadTimeout: serverTimeout,
	}
	if useTLS {
		opts.TLSConfig = &tls.Config{ServerName: hostOnly(addr)} //nolint:gosec // InsecureSkipVerify stays false: a changed/unknown certificate must fail, as it does for every other protocol here
	}
	cl := redis.NewClient(opts)
	ctx, cancel := context.WithTimeout(context.Background(), serverTimeout)
	defer cancel()
	info, err := cl.Info(ctx).Result()
	if err != nil {
		_ = cl.Close()
		return RedisInfo{}, fmt.Errorf("could not connect to Redis at %s: %w", addr, err)
	}
	m := parseRedisInfo(info)
	mode := "standalone"
	if m["cluster_enabled"] == "1" {
		mode = "cluster"
	}
	sess.rmu.Lock()
	if sess.redis != nil {
		sess.redis.close()
	}
	sess.redis = &redisState{client: cl, mode: mode, address: addr, username: username, password: password, tls: useTLS, db: db}
	sess.rmu.Unlock()
	return RedisInfo{Mode: mode, Version: m["redis_version"], Role: m["role"], DB: db}, nil
}

func hostOnly(addr string) string {
	h, _, err := net.SplitHostPort(addr)
	if err != nil {
		return addr
	}
	return h
}

// RedisConnect opens (or reopens) the Redis connection of the Server panel's own session, through its SSH connection.
func (s *ServerService) RedisConnect(sid, address, username, password string, useTLS bool, db int) (RedisInfo, error) {
	sess, err := s.get(sid)
	if err != nil {
		return RedisInfo{}, err
	}
	info, err := s.connectRedis(sess, sess.client, address, username, password, useTLS, db)
	if err != nil {
		return RedisInfo{}, err
	}
	s.c.record(domain.ActConnect, sess.hostID, sess.label, "Redis connection opened ("+address+")", true)
	return info, nil
}

// TestRedisConn dials address directly (never through a host's SSH connection, and never keeping anything open or
// recorded) and confirms it speaks Redis: "Test connection" on the standalone Add/Edit form, before anything is saved.
func (s *ServerService) TestRedisConn(address, username, password string, useTLS bool, db int) (RedisInfo, error) {
	sess := &serverSession{}
	info, err := s.connectRedis(sess, nil, address, username, password, useTLS, db)
	sess.rmu.Lock()
	rs := sess.redis
	sess.rmu.Unlock()
	rs.close()
	return info, err
}

var (
	errNotConnectedToRedis = errors.New("not connected to Redis: open the connection first")
	errNotACluster         = errors.New("this Redis is not a cluster")
	errNodeNotFound        = errors.New("that node was not found")
)

// redisOf returns the session's open Redis client, or an error the tab shows as "not connected yet".
func (s *ServerService) redisOf(sid string) (*redis.Client, error) {
	sess, err := s.get(sid)
	if err != nil {
		return nil, err
	}
	sess.rmu.Lock()
	rs := sess.redis
	sess.rmu.Unlock()
	if rs == nil || rs.client == nil {
		return nil, errNotConnectedToRedis
	}
	return rs.client, nil
}

// parseRedisInfo turns the text INFO answers into a map: every "key:value" line, section headers ("# Server") and blank
// lines dropped.
func parseRedisInfo(info string) map[string]string {
	out := map[string]string{}
	for _, line := range strings.Split(info, "\n") {
		line = strings.TrimRight(line, "\r")
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		if i := strings.IndexByte(line, ':'); i > 0 {
			out[line[:i]] = line[i+1:]
		}
	}
	return out
}

func infoInt(m map[string]string, key string) int64 {
	v, _ := strconv.ParseInt(m[key], 10, 64)
	return v
}

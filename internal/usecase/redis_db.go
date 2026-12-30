package usecase

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"strings"

	"github.com/redis/go-redis/v9"
)

// redisDefaultDatabases is how many databases a Redis has unless its config says otherwise; managed services (ElastiCache)
// refuse CONFIG GET, so this is what the picker offers there.
const redisDefaultDatabases = 16

// redisMaxDatabases bounds the picker and SELECT: a config with more is possible, but no screen lists thousands.
const redisMaxDatabases = 256

// RedisDB is one database of a Redis server, as INFO keyspace counts it.
type RedisDB struct {
	Index   int   `json:"index"`
	Keys    int64 `json:"keys"`
	Expires int64 `json:"expires"`
}

// RedisDBList is what the database picker offers: how many there are, which one this session uses, and the ones
// holding keys (an empty database is not listed by INFO, so it is simply absent here).
type RedisDBList struct {
	Count   int       `json:"count"`
	Current int       `json:"current"`
	DBs     []RedisDB `json:"dbs"`
}

// parseRedisKeyspace reads INFO keyspace lines such as "db0:keys=3,expires=1,avg_ttl=0".
func parseRedisKeyspace(info string) []RedisDB {
	out := []RedisDB{}
	for _, line := range strings.Split(info, "\n") {
		line = strings.TrimRight(line, "\r")
		if !strings.HasPrefix(line, "db") {
			continue
		}
		name, rest, ok := strings.Cut(line, ":")
		if !ok {
			continue
		}
		idx, err := strconv.Atoi(strings.TrimPrefix(name, "db"))
		if err != nil {
			continue
		}
		db := RedisDB{Index: idx}
		for _, kv := range strings.Split(rest, ",") {
			k, v, _ := strings.Cut(kv, "=")
			n, _ := strconv.ParseInt(v, 10, 64)
			switch k {
			case "keys":
				db.Keys = n
			case "expires":
				db.Expires = n
			}
		}
		out = append(out, db)
	}
	return out
}

// RedisDatabases lists the databases for the picker.
func (s *ServerService) RedisDatabases(sid string) (RedisDBList, error) {
	sess, err := s.get(sid)
	if err != nil {
		return RedisDBList{}, err
	}
	sess.rmu.Lock()
	rs := sess.redis
	sess.rmu.Unlock()
	if rs == nil || rs.client == nil {
		return RedisDBList{}, errNotConnectedToRedis
	}
	ctx, cancel := context.WithTimeout(context.Background(), serverTimeout)
	defer cancel()
	info, err := rs.client.Info(ctx).Result()
	if err != nil {
		return RedisDBList{}, err
	}
	list := RedisDBList{Count: redisDefaultDatabases, Current: rs.db, DBs: parseRedisKeyspace(info)}
	if rs.mode == "cluster" {
		list.Count = 1
	} else if cfg, err := rs.client.ConfigGet(ctx, "databases").Result(); err == nil { // refused by managed services: keep 16
		if n, err := strconv.Atoi(cfg["databases"]); err == nil && n > 0 {
			list.Count = min(n, redisMaxDatabases)
		}
	}
	for _, d := range list.DBs { // a database holding keys is always offered, whatever the count said
		list.Count = max(list.Count, min(d.Index+1, redisMaxDatabases))
	}
	list.Count = max(list.Count, rs.db+1)
	return list, nil
}

// RedisSelectDB moves the whole session to another database. SELECT sent down a pooled client would move one of its
// connections only, so the next command would land on either database at random; instead a new client is built with
// the same address, login, TLS and tunnel, and the new database is tried before the old client is let go, so a database
// that does not exist leaves the session as it was.
func (s *ServerService) RedisSelectDB(sid string, db int) (RedisInfo, error) {
	sess, err := s.get(sid)
	if err != nil {
		return RedisInfo{}, err
	}
	sess.rmu.Lock()
	rs := sess.redis
	sess.rmu.Unlock()
	if rs == nil || rs.client == nil {
		return RedisInfo{}, errNotConnectedToRedis
	}
	if db < 0 || db >= redisMaxDatabases {
		return RedisInfo{}, fmt.Errorf("there is no database %d", db)
	}
	if rs.mode == "cluster" && db != 0 {
		return RedisInfo{}, errors.New("a Redis cluster has only database 0")
	}
	opts := *rs.client.Options()
	opts.DB = db
	cl := redis.NewClient(&opts)
	ctx, cancel := context.WithTimeout(context.Background(), serverTimeout)
	defer cancel()
	info, err := cl.Info(ctx).Result()
	if err != nil {
		_ = cl.Close()
		if strings.Contains(err.Error(), "out of range") {
			return RedisInfo{}, fmt.Errorf("there is no database %d on this server", db)
		}
		return RedisInfo{}, err
	}
	sess.rmu.Lock()
	if sess.redis != rs { // the connection was replaced meanwhile: do not undo that
		sess.rmu.Unlock()
		_ = cl.Close()
		return RedisInfo{}, errors.New("the connection changed while switching the database: try again")
	}
	next := *rs
	next.client, next.db = cl, db
	sess.redis = &next
	sess.rmu.Unlock()
	rs.close()
	m := parseRedisInfo(info)
	return RedisInfo{Mode: rs.mode, Version: m["redis_version"], Role: m["role"], DB: db}, nil
}

// redisCLIRefused names the commands the CLI tab does not send, with why: the tab shares a pool of connections, so a
// command that needs one connection for several lines (a transaction), holds a connection forever (subscribe, monitor)
// or changes or closes the connection itself (a login, a reset) would break the commands that come after it.
func redisCLIRefused(cmd string) string {
	switch cmd {
	case "MULTI", "EXEC", "DISCARD", "WATCH", "UNWATCH":
		return "a transaction needs one connection from MULTI to EXEC, and this tab shares several: run it in redis-cli in a terminal"
	case "SUBSCRIBE", "PSUBSCRIBE", "SSUBSCRIBE", "UNSUBSCRIBE", "PUNSUBSCRIBE", "SUNSUBSCRIBE", "MONITOR", "SYNC", "PSYNC":
		return "it keeps the connection listening for good: run it in redis-cli in a terminal"
	case "AUTH", "HELLO", "RESET", "QUIT":
		return "it would change or close a connection this tab shares: change the login in the connection's settings instead"
	}
	return ""
}

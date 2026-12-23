package usecase

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/redis/go-redis/v9"
)

// The Redis tab's reads: a key table (SCAN, paged), one key's value, and the server's own numbers (INFO). Read only — writes
// are in redis_write.go. Every argument from the screen (a pattern, a key, a cursor) is checked before it reaches a command;
// go-redis never builds a command by concatenating strings, so this is about catching a pathological or mistaken value, not
// about escaping.

const (
	redisMaxPattern = 200 // SCAN MATCH pattern
	redisScanCount  = 200 // keys asked for per SCAN page
	// a filtered search may match few keys: each SCAN then walks this many, and one call keeps walking until it has a
	// page of matches, the keyspace ends, or this much time has gone (the screen asks again for the rest)
	redisSearchScanCount = 1000
	redisSearchBudget    = 1500 * time.Millisecond
	redisMaxCollection   = 500 // items of a hash/list/set/zset/stream read at once
	redisMaxString       = 64 << 10
	redisMaxKeyLen       = 1024
)

// redisPatternRe accepts printable ASCII only: a key pattern typed on screen never needs a binary byte.
var redisPatternRe = regexp.MustCompile(`^[\x20-\x7E]{0,200}$`)

func validRedisPattern(p string) error {
	if len(p) > redisMaxPattern || !redisPatternRe.MatchString(p) {
		return errors.New("that is not a valid pattern")
	}
	return nil
}

func validRedisKey(key string) error {
	if key == "" {
		return errors.New("a key is required")
	}
	if len(key) > redisMaxKeyLen {
		return errors.New("that key is too long")
	}
	return nil
}

// RedisOverview is the server's own numbers: INFO and DBSIZE, turned into what the Overview tab draws.
type RedisOverview struct {
	Mode             string `json:"mode"`
	Version          string `json:"version"`
	Role             string `json:"role"`
	UptimeSec        int64  `json:"uptime_sec"`
	ConnectedClients int64  `json:"connected_clients"`
	UsedMemory       int64  `json:"used_memory"`
	UsedMemoryHuman  string `json:"used_memory_human"`
	OpsPerSec        int64  `json:"ops_per_sec"`
	KeyspaceHits     int64  `json:"keyspace_hits"`
	KeyspaceMisses   int64  `json:"keyspace_misses"`
	DBSize           int64  `json:"db_size"`
	// 0 when no limit is set
	MaxMemory      int64  `json:"max_memory"`
	MaxMemoryHuman string `json:"max_memory_human"`
	// a fork that names itself (Valkey: server_name, valkey_version); empty for Redis itself
	ServerName    string `json:"server_name"`
	ServerVersion string `json:"server_version"`
	// every line of INFO, by section, in the order the server gave them
	Sections []RedisInfoSection `json:"sections"`
}

type RedisInfoField struct {
	Key   string `json:"key"`
	Value string `json:"value"`
}

type RedisInfoSection struct {
	Name   string           `json:"name"`
	Fields []RedisInfoField `json:"fields"`
}

// parseRedisInfoSections keeps INFO's own grouping ("# Memory") and order; a section with no field (Modules on a server
// with none loaded) is kept too, so the screen shows it is empty rather than missing.
func parseRedisInfoSections(info string) []RedisInfoSection {
	out := []RedisInfoSection{}
	for _, line := range strings.Split(info, "\n") {
		line = strings.TrimRight(line, "\r")
		if line == "" {
			continue
		}
		if strings.HasPrefix(line, "#") {
			out = append(out, RedisInfoSection{Name: strings.TrimSpace(strings.TrimPrefix(line, "#")), Fields: []RedisInfoField{}})
			continue
		}
		i := strings.IndexByte(line, ':')
		if i <= 0 {
			continue
		}
		if len(out) == 0 {
			out = append(out, RedisInfoSection{Name: "Info", Fields: []RedisInfoField{}})
		}
		last := &out[len(out)-1]
		last.Fields = append(last.Fields, RedisInfoField{Key: line[:i], Value: line[i+1:]})
	}
	return out
}

func parseRedisOverview(info string, dbsize int64) RedisOverview {
	m := parseRedisInfo(info)
	mode := "standalone"
	if m["cluster_enabled"] == "1" {
		mode = "cluster"
	}
	return RedisOverview{
		Mode: mode, Version: m["redis_version"], Role: m["role"],
		UptimeSec: infoInt(m, "uptime_in_seconds"), ConnectedClients: infoInt(m, "connected_clients"),
		UsedMemory: infoInt(m, "used_memory"), UsedMemoryHuman: m["used_memory_human"],
		OpsPerSec:    infoInt(m, "instantaneous_ops_per_sec"),
		KeyspaceHits: infoInt(m, "keyspace_hits"), KeyspaceMisses: infoInt(m, "keyspace_misses"),
		DBSize:    dbsize,
		MaxMemory: infoInt(m, "maxmemory"), MaxMemoryHuman: m["maxmemory_human"],
		ServerName: m["server_name"], ServerVersion: m[m["server_name"]+"_version"],
		Sections: parseRedisInfoSections(info),
	}
}

// RedisOverview reads the server's own numbers.
func (s *ServerService) RedisOverview(sid string) (RedisOverview, error) {
	cl, err := s.redisOf(sid)
	if err != nil {
		return RedisOverview{}, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), serverTimeout)
	defer cancel()
	info, err := cl.Info(ctx).Result()
	if err != nil {
		return RedisOverview{}, err
	}
	size, _ := cl.DBSize(ctx).Result() // a login without the rights to it is shown 0, not an error
	return parseRedisOverview(info, size), nil
}

// RedisKeyRow is one key of a RedisKeyList: enough to fill the table without reading the value.
type RedisKeyRow struct {
	Key       string `json:"key"`
	Type      string `json:"type"`
	TTLSec    int64  `json:"ttl_sec"`    // -1 = no expiry
	SizeBytes int64  `json:"size_bytes"` // -1 = unknown (MEMORY USAGE is not always allowed or built in)
}

// RedisKeyList is one SCAN page. Cursor is "" when there is no more to load.
type RedisKeyList struct {
	Rows   []RedisKeyRow `json:"rows"`
	Cursor string        `json:"cursor"`
}

func parseRedisCursor(c string) uint64 {
	v, _ := strconv.ParseUint(c, 10, 64)
	return v
}

// redisPlainSearch reports whether a filter is plain text rather than a pattern: it holds none of SCAN's glob
// characters, so it is looked for as part of a key name (and as a whole key name, put first) instead of as a pattern
// that would only ever match a key named exactly that.
func redisPlainSearch(p string) bool {
	return p != "" && !strings.ContainsAny(p, `*?[]\`)
}

// RedisKeys reads one page of the keyspace: pattern may be "" (every key), cursor is "" for the first page and then whatever
// the previous call returned, count is clamped to a sane page size.
func (s *ServerService) RedisKeys(sid, pattern, cursor string, count int) (RedisKeyList, error) {
	cl, err := s.redisOf(sid)
	if err != nil {
		return RedisKeyList{}, err
	}
	if err := validRedisPattern(pattern); err != nil {
		return RedisKeyList{}, err
	}
	if count <= 0 || count > redisScanCount {
		count = redisScanCount
	}
	ctx, cancel := context.WithTimeout(context.Background(), serverTimeout)
	defer cancel()
	match, perScan := pattern, int64(count)
	var keys []string
	if redisPlainSearch(pattern) {
		match = "*" + pattern + "*"
		if cursor == "" { // the whole name first: one EXISTS, however big the keyspace
			if n, err := cl.Exists(ctx, pattern).Result(); err == nil && n > 0 {
				keys = append(keys, pattern)
			}
		}
	}
	if match != "" && match != "*" {
		perScan = redisSearchScanCount
	}
	start := time.Now()
	next := parseRedisCursor(cursor)
	for {
		page, n, err := cl.Scan(ctx, next, match, perScan).Result()
		if err != nil {
			return RedisKeyList{}, err
		}
		for _, k := range page {
			if k != pattern || !redisPlainSearch(pattern) { // the whole-name match was put first already
				keys = append(keys, k)
			}
		}
		next = n
		if next == 0 || len(keys) >= count || perScan == int64(count) || time.Since(start) >= redisSearchBudget {
			break
		}
	}
	rows := make([]RedisKeyRow, len(keys))
	for i, k := range keys {
		rows[i] = RedisKeyRow{Key: k}
	}
	if len(keys) > 0 {
		pipe := cl.Pipeline()
		typeCmds := make([]*redis.StatusCmd, len(keys))
		ttlCmds := make([]*redis.DurationCmd, len(keys))
		sizeCmds := make([]*redis.IntCmd, len(keys))
		for i, k := range keys {
			typeCmds[i] = pipe.Type(ctx, k)
			ttlCmds[i] = pipe.TTL(ctx, k)
			sizeCmds[i] = pipe.MemoryUsage(ctx, k)
		}
		_, _ = pipe.Exec(ctx) // a key gone since SCAN just leaves that row's fields at their zero value below
		for i := range keys {
			rows[i].Type, _ = typeCmds[i].Result()
			rows[i].TTLSec = -1
			if d, err := ttlCmds[i].Result(); err == nil && d > 0 {
				rows[i].TTLSec = int64(d.Seconds())
			}
			rows[i].SizeBytes = -1
			if v, err := sizeCmds[i].Result(); err == nil {
				rows[i].SizeBytes = v
			}
		}
	}
	nextCursor := ""
	if next != 0 {
		nextCursor = strconv.FormatUint(next, 10)
	}
	return RedisKeyList{Rows: rows, Cursor: nextCursor}, nil
}

// RedisZMember is one member of a sorted set.
type RedisZMember struct {
	Member string  `json:"member"`
	Score  float64 `json:"score"`
}

// RedisStreamEntry is one entry of a stream.
type RedisStreamEntry struct {
	ID     string            `json:"id"`
	Fields map[string]string `json:"fields"`
}

// RedisValue is one key's value, read in the shape its type has. Only the field of its own Type is set. Truncated says the
// value had more than this read; the full value is never silently cut without saying so.
type RedisValue struct {
	Type      string             `json:"type"`
	TTLSec    int64              `json:"ttl_sec"`
	String    string             `json:"string,omitempty"`
	Hash      map[string]string  `json:"hash,omitempty"`
	List      []string           `json:"list,omitempty"`
	Set       []string           `json:"set,omitempty"`
	ZSet      []RedisZMember     `json:"zset,omitempty"`
	Stream    []RedisStreamEntry `json:"stream,omitempty"`
	Truncated bool               `json:"truncated"`
}

func capHash(h map[string]string, max int) (map[string]string, bool) {
	if len(h) <= max {
		return h, false
	}
	out := make(map[string]string, max)
	i := 0
	for k, v := range h {
		if i >= max {
			break
		}
		out[k] = v
		i++
	}
	return out, true
}

// RedisValue reads one key's value, capped so a huge collection cannot hang the tab.
func (s *ServerService) RedisValue(sid, key string) (RedisValue, error) {
	cl, err := s.redisOf(sid)
	if err != nil {
		return RedisValue{}, err
	}
	if err := validRedisKey(key); err != nil {
		return RedisValue{}, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), serverTimeout)
	defer cancel()
	typ, err := cl.Type(ctx, key).Result()
	if err != nil {
		return RedisValue{}, err
	}
	if typ == "none" {
		return RedisValue{}, errors.New("that key does not exist")
	}
	v := RedisValue{Type: typ, TTLSec: -1}
	if d, err := cl.TTL(ctx, key).Result(); err == nil && d > 0 {
		v.TTLSec = int64(d.Seconds())
	}
	switch typ {
	case "string":
		str, err := cl.Get(ctx, key).Result()
		if err != nil && !errors.Is(err, redis.Nil) {
			return RedisValue{}, err
		}
		if len(str) > redisMaxString {
			v.String, v.Truncated = str[:redisMaxString], true
		} else {
			v.String = str
		}
	case "hash":
		h, err := cl.HGetAll(ctx, key).Result()
		if err != nil {
			return RedisValue{}, err
		}
		v.Hash, v.Truncated = capHash(h, redisMaxCollection)
	case "list":
		l, err := cl.LRange(ctx, key, 0, redisMaxCollection-1).Result()
		if err != nil {
			return RedisValue{}, err
		}
		total, _ := cl.LLen(ctx, key).Result()
		v.List, v.Truncated = l, total > int64(len(l))
	case "set":
		mem, scanCursor, err := cl.SScan(ctx, key, 0, "", int64(redisMaxCollection)).Result()
		if err != nil {
			return RedisValue{}, err
		}
		if len(mem) > redisMaxCollection {
			mem = mem[:redisMaxCollection]
		}
		v.Set, v.Truncated = mem, scanCursor != 0
	case "zset":
		z, err := cl.ZRangeWithScores(ctx, key, 0, redisMaxCollection-1).Result()
		if err != nil {
			return RedisValue{}, err
		}
		total, _ := cl.ZCard(ctx, key).Result()
		for _, m := range z {
			v.ZSet = append(v.ZSet, RedisZMember{Member: fmt.Sprint(m.Member), Score: m.Score})
		}
		v.Truncated = total > int64(len(z))
	case "stream":
		entries, err := cl.XRangeN(ctx, key, "-", "+", int64(redisMaxCollection)).Result()
		if err != nil {
			return RedisValue{}, err
		}
		for _, e := range entries {
			fields := make(map[string]string, len(e.Values))
			for k, val := range e.Values {
				fields[k] = fmt.Sprint(val)
			}
			v.Stream = append(v.Stream, RedisStreamEntry{ID: e.ID, Fields: fields})
		}
	default:
		return RedisValue{}, fmt.Errorf("%q is not a key type this tab can show yet", typ)
	}
	return v, nil
}

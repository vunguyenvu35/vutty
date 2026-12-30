package usecase

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"time"

	"github.com/redis/go-redis/v9"
)

// The Keys view's "Add key", "Export…" and "Import…". An export is a snapshot for moving a handful of keys between
// environments (a QC database to a local one), not a backup: it is capped, and a type it cannot carry as JSON (a stream,
// a module type) is counted as skipped rather than guessed at. Each key is written in one MULTI/EXEC, so a key is never
// left half-imported.

const (
	redisExportMaxKeys  = 10000
	redisExportMaxBytes = 32 << 20
	redisImportMaxKeys  = 10000
	redisTransferTime   = 2 * time.Minute
	redisImportMaxErrs  = 20
	redisImportMaxFile  = 64 << 20
	// RedisExportFormat names an export file, so an import can tell one from any other JSON
	RedisExportFormat = "vutty-redis-export"
)

// RedisKeyData is one whole key: its type, its TTL (-1 for none) and its value, in the one field its type uses.
type RedisKeyData struct {
	Key    string            `json:"key"`
	Type   string            `json:"type"`
	TTLSec int64             `json:"ttl_sec"`
	String string            `json:"string,omitempty"`
	Hash   map[string]string `json:"hash,omitempty"`
	List   []string          `json:"list,omitempty"`
	Set    []string          `json:"set,omitempty"`
	ZSet   []RedisZMember    `json:"zset,omitempty"`
}

type RedisExportResult struct {
	Entries []RedisKeyData `json:"entries"`
	// keys of a type an export does not carry (a stream, a module type)
	Skipped int `json:"skipped"`
	// stopped at the key or size cap: more keys match than are in Entries
	Truncated bool `json:"truncated"`
}

type RedisImportResult struct {
	Imported int `json:"imported"`
	// already there, and the import was asked not to replace
	Skipped int      `json:"skipped"`
	Failed  int      `json:"failed"`
	Errors  []string `json:"errors"`
}

type exportStatus int

const (
	exported exportStatus = iota
	unsupported
	gone
)

// readKey reads a whole key, with no cap of its own (the export's total size cap applies across keys).
func readKey(ctx context.Context, cl *redis.Client, key string) (RedisKeyData, int, exportStatus, error) {
	typ, err := cl.Type(ctx, key).Result()
	if err != nil {
		return RedisKeyData{}, 0, gone, err
	}
	d := RedisKeyData{Key: key, Type: typ, TTLSec: -1}
	size := len(key)
	switch typ {
	case "none":
		return d, 0, gone, nil
	case "string":
		v, err := cl.Get(ctx, key).Result()
		if errors.Is(err, redis.Nil) {
			return d, 0, gone, nil
		}
		if err != nil {
			return d, 0, gone, err
		}
		d.String, size = v, size+len(v)
	case "hash":
		h, err := cl.HGetAll(ctx, key).Result()
		if err != nil {
			return d, 0, gone, err
		}
		for f, v := range h {
			size += len(f) + len(v)
		}
		d.Hash = h
	case "list":
		l, err := cl.LRange(ctx, key, 0, -1).Result()
		if err != nil {
			return d, 0, gone, err
		}
		for _, v := range l {
			size += len(v)
		}
		d.List = l
	case "set":
		m, err := cl.SMembers(ctx, key).Result()
		if err != nil {
			return d, 0, gone, err
		}
		for _, v := range m {
			size += len(v)
		}
		d.Set = m
	case "zset":
		z, err := cl.ZRangeWithScores(ctx, key, 0, -1).Result()
		if err != nil {
			return d, 0, gone, err
		}
		for _, m := range z {
			member := fmt.Sprint(m.Member)
			d.ZSet = append(d.ZSet, RedisZMember{Member: member, Score: m.Score})
			size += len(member) + 8
		}
	default:
		return d, 0, unsupported, nil
	}
	// rounded up, so a key a moment from expiring still gets an expiry rather than none
	if ttl, err := cl.PTTL(ctx, key).Result(); err == nil && ttl > 0 {
		d.TTLSec = int64((ttl + time.Second - 1) / time.Second)
	}
	return d, size, exported, nil
}

// RedisExport reads every key matching pattern (all of them when it is empty), up to redisExportMaxKeys keys or
// redisExportMaxBytes of values, whichever comes first.
func (s *ServerService) RedisExport(sid, pattern string) (RedisExportResult, error) {
	res := RedisExportResult{Entries: []RedisKeyData{}}
	cl, err := s.redisOf(sid)
	if err != nil {
		return res, err
	}
	if pattern == "" {
		pattern = "*"
	}
	if err := validRedisPattern(pattern); err != nil {
		return res, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), redisTransferTime)
	defer cancel()
	seen := map[string]bool{} // SCAN may return a key more than once
	size := 0
	var cursor uint64
	for {
		keys, next, err := cl.Scan(ctx, cursor, pattern, 500).Result()
		if err != nil {
			return res, err
		}
		for _, k := range keys {
			if seen[k] {
				continue
			}
			seen[k] = true
			if len(res.Entries) >= redisExportMaxKeys || size >= redisExportMaxBytes {
				res.Truncated = true
				return res, nil
			}
			d, n, st, err := readKey(ctx, cl, k)
			if err != nil {
				return res, err
			}
			switch st {
			case exported:
				res.Entries = append(res.Entries, d)
				size += n
			case unsupported:
				res.Skipped++
			}
		}
		cursor = next
		if cursor == 0 {
			return res, nil
		}
	}
}

// writeKey replaces key with d's value and TTL in one MULTI/EXEC.
func writeKey(ctx context.Context, cl *redis.Client, d RedisKeyData) error {
	pipe := cl.TxPipeline()
	pipe.Del(ctx, d.Key)
	switch d.Type {
	case "string":
		pipe.Set(ctx, d.Key, d.String, 0)
	case "hash":
		if len(d.Hash) == 0 {
			return errors.New("a hash needs at least one field")
		}
		args := make([]any, 0, 2*len(d.Hash))
		for f, v := range d.Hash {
			args = append(args, f, v)
		}
		pipe.HSet(ctx, d.Key, args...)
	case "list":
		if len(d.List) == 0 {
			return errors.New("a list needs at least one item")
		}
		args := make([]any, len(d.List))
		for i, v := range d.List {
			args[i] = v
		}
		pipe.RPush(ctx, d.Key, args...)
	case "set":
		if len(d.Set) == 0 {
			return errors.New("a set needs at least one member")
		}
		args := make([]any, len(d.Set))
		for i, v := range d.Set {
			args[i] = v
		}
		pipe.SAdd(ctx, d.Key, args...)
	case "zset":
		if len(d.ZSet) == 0 {
			return errors.New("a sorted set needs at least one member")
		}
		zs := make([]redis.Z, len(d.ZSet))
		for i, m := range d.ZSet {
			zs[i] = redis.Z{Member: m.Member, Score: m.Score}
		}
		pipe.ZAdd(ctx, d.Key, zs...)
	default:
		return fmt.Errorf("the type %q cannot be written", d.Type)
	}
	if d.TTLSec > 0 {
		pipe.Expire(ctx, d.Key, time.Duration(d.TTLSec)*time.Second)
	}
	_, err := pipe.Exec(ctx)
	return err
}

// RedisAddKey creates a new key; it refuses one that already exists, so adding never overwrites by mistake.
func (s *ServerService) RedisAddKey(sid string, d RedisKeyData) error {
	cl, err := s.redisOf(sid)
	if err != nil {
		return err
	}
	if err := validRedisKey(d.Key); err != nil {
		return err
	}
	ctx, cancel := redisCtx()
	defer cancel()
	n, err := cl.Exists(ctx, d.Key).Result()
	if err != nil {
		return err
	}
	if n > 0 {
		return errors.New("that key already exists")
	}
	err = writeKey(ctx, cl, d)
	s.audit(sid, fmt.Sprintf("Redis: added the %s key %s", d.Type, d.Key), err)
	return err
}

// RedisImport writes each key of entries. A key that already exists is skipped unless replace is set, in which case
// it is replaced as a whole. One key failing does not stop the others: the result counts and names the failures.
func (s *ServerService) RedisImport(sid string, entries []RedisKeyData, replace bool) (RedisImportResult, error) {
	res := RedisImportResult{Errors: []string{}}
	cl, err := s.redisOf(sid)
	if err != nil {
		return res, err
	}
	if len(entries) > redisImportMaxKeys {
		return res, fmt.Errorf("that file has %d keys; at most %d are imported at once", len(entries), redisImportMaxKeys)
	}
	ctx, cancel := context.WithTimeout(context.Background(), redisTransferTime)
	defer cancel()
	fail := func(key string, err error) {
		res.Failed++
		if len(res.Errors) < redisImportMaxErrs {
			res.Errors = append(res.Errors, key+": "+err.Error())
		}
	}
	for _, d := range entries {
		if err := validRedisKey(d.Key); err != nil {
			fail(d.Key, err)
			continue
		}
		if !replace {
			n, err := cl.Exists(ctx, d.Key).Result()
			if err != nil {
				fail(d.Key, err)
				continue
			}
			if n > 0 {
				res.Skipped++
				continue
			}
		}
		if err := writeKey(ctx, cl, d); err != nil {
			fail(d.Key, err)
			continue
		}
		res.Imported++
	}
	var auditErr error
	if res.Failed > 0 {
		auditErr = fmt.Errorf("%d failed", res.Failed)
	}
	s.audit(sid, fmt.Sprintf("Redis: imported %d keys (%d skipped, %d failed)", res.Imported, res.Skipped, res.Failed), auditErr)
	return res, nil
}

// redisExportFile is the file "Export…" writes: the keys and where they came from.
type redisExportFile struct {
	Format  string         `json:"format"`
	Entries []RedisKeyData `json:"entries"`
}

// RedisReadImportFile reads an export file picked for "Import…", so the screen can say how many keys it holds before
// anything is written. A bare JSON array of keys is taken too.
func (s *ServerService) RedisReadImportFile(path string) ([]RedisKeyData, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	b, err := io.ReadAll(io.LimitReader(f, redisImportMaxFile+1))
	if err != nil {
		return nil, err
	}
	if len(b) > redisImportMaxFile {
		return nil, errors.New("that file is too large to import")
	}
	var entries []RedisKeyData
	if err := json.Unmarshal(b, &entries); err != nil {
		var file redisExportFile
		if err := json.Unmarshal(b, &file); err != nil || file.Format != RedisExportFormat {
			return nil, errors.New("that file is not a Redis export")
		}
		entries = file.Entries
	}
	if len(entries) > redisImportMaxKeys {
		return nil, fmt.Errorf("that file has %d keys; at most %d are imported at once", len(entries), redisImportMaxKeys)
	}
	if entries == nil {
		entries = []RedisKeyData{}
	}
	return entries, nil
}

package usecase

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/redis/go-redis/v9"
)

// The Redis tab's writes: each one is a single, named Redis command, asked for by the screen after its own confirm dialog
// (the backend does not ask again) and recorded to the activity log with audit, the way a service restart or a container
// stop already is. There is no free-form command: only what is written here ever reaches the connection. Editing a list
// item by item is not offered yet; a list can still be removed as a whole key with RedisDelete.

func redisCtx() (context.Context, context.CancelFunc) {
	return context.WithTimeout(context.Background(), serverTimeout)
}

// RedisSetString writes (or overwrites) a string key. redis.KeepTTL keeps whatever expiry it had; a brand new key gets none.
func (s *ServerService) RedisSetString(sid, key, value string) error {
	cl, err := s.redisOf(sid)
	if err != nil {
		return err
	}
	if err := validRedisKey(key); err != nil {
		return err
	}
	ctx, cancel := redisCtx()
	defer cancel()
	err = cl.Set(ctx, key, value, redis.KeepTTL).Err()
	s.audit(sid, "Redis: set the string value of "+key, err)
	return err
}

// RedisHashSet sets (or adds) one field of a hash.
func (s *ServerService) RedisHashSet(sid, key, field, value string) error {
	cl, err := s.redisOf(sid)
	if err != nil {
		return err
	}
	if err := validRedisKey(key); err != nil {
		return err
	}
	if err := validRedisKey(field); err != nil {
		return err
	}
	ctx, cancel := redisCtx()
	defer cancel()
	err = cl.HSet(ctx, key, field, value).Err()
	s.audit(sid, fmt.Sprintf("Redis: set the hash field %s of %s", field, key), err)
	return err
}

// RedisHashDel removes one field of a hash (the key itself stays, even if it becomes empty: Redis then removes it).
func (s *ServerService) RedisHashDel(sid, key, field string) error {
	cl, err := s.redisOf(sid)
	if err != nil {
		return err
	}
	if err := validRedisKey(key); err != nil {
		return err
	}
	if err := validRedisKey(field); err != nil {
		return err
	}
	ctx, cancel := redisCtx()
	defer cancel()
	err = cl.HDel(ctx, key, field).Err()
	s.audit(sid, fmt.Sprintf("Redis: removed the hash field %s of %s", field, key), err)
	return err
}

// RedisSetAdd adds one member to a set.
func (s *ServerService) RedisSetAdd(sid, key, member string) error {
	cl, err := s.redisOf(sid)
	if err != nil {
		return err
	}
	if err := validRedisKey(key); err != nil {
		return err
	}
	ctx, cancel := redisCtx()
	defer cancel()
	err = cl.SAdd(ctx, key, member).Err()
	s.audit(sid, "Redis: added a member to the set "+key, err)
	return err
}

// RedisSetRem removes one member of a set.
func (s *ServerService) RedisSetRem(sid, key, member string) error {
	cl, err := s.redisOf(sid)
	if err != nil {
		return err
	}
	if err := validRedisKey(key); err != nil {
		return err
	}
	ctx, cancel := redisCtx()
	defer cancel()
	err = cl.SRem(ctx, key, member).Err()
	s.audit(sid, "Redis: removed a member of the set "+key, err)
	return err
}

// RedisZAdd adds (or re-scores) one member of a sorted set.
func (s *ServerService) RedisZAdd(sid, key, member string, score float64) error {
	cl, err := s.redisOf(sid)
	if err != nil {
		return err
	}
	if err := validRedisKey(key); err != nil {
		return err
	}
	ctx, cancel := redisCtx()
	defer cancel()
	err = cl.ZAdd(ctx, key, redis.Z{Score: score, Member: member}).Err()
	s.audit(sid, "Redis: added a member to the sorted set "+key, err)
	return err
}

// RedisZRem removes one member of a sorted set.
func (s *ServerService) RedisZRem(sid, key, member string) error {
	cl, err := s.redisOf(sid)
	if err != nil {
		return err
	}
	if err := validRedisKey(key); err != nil {
		return err
	}
	ctx, cancel := redisCtx()
	defer cancel()
	err = cl.ZRem(ctx, key, member).Err()
	s.audit(sid, "Redis: removed a member of the sorted set "+key, err)
	return err
}

const redisMaxDeleteKeys = 200

// RedisDelete deletes whole keys (not a field or a member). The screen already confirmed; this is the deletion itself.
func (s *ServerService) RedisDelete(sid string, keys []string) (int64, error) {
	cl, err := s.redisOf(sid)
	if err != nil {
		return 0, err
	}
	if len(keys) == 0 {
		return 0, errors.New("no key was given")
	}
	if len(keys) > redisMaxDeleteKeys {
		return 0, errors.New("that is too many keys at once")
	}
	for _, k := range keys {
		if err := validRedisKey(k); err != nil {
			return 0, err
		}
	}
	ctx, cancel := redisCtx()
	defer cancel()
	n, err := cl.Del(ctx, keys...).Result()
	what := "Redis: deleted the key " + keys[0]
	if len(keys) > 1 {
		what = fmt.Sprintf("Redis: deleted %d keys", len(keys))
	}
	s.audit(sid, what, err)
	return n, err
}

const redisMaxTTL = 100 * 365 * 24 * 3600 // about a century: enough for "effectively forever", not so much it is a mistake

// RedisExpire sets how many seconds a key has left to live.
func (s *ServerService) RedisExpire(sid, key string, ttlSec int) error {
	cl, err := s.redisOf(sid)
	if err != nil {
		return err
	}
	if err := validRedisKey(key); err != nil {
		return err
	}
	if ttlSec <= 0 || ttlSec > redisMaxTTL {
		return errors.New("that is not a valid TTL")
	}
	ctx, cancel := redisCtx()
	defer cancel()
	err = cl.Expire(ctx, key, time.Duration(ttlSec)*time.Second).Err()
	s.audit(sid, "Redis: changed the TTL of "+key, err)
	return err
}

// RedisPersist removes a key's TTL: it stays until deleted.
func (s *ServerService) RedisPersist(sid, key string) error {
	cl, err := s.redisOf(sid)
	if err != nil {
		return err
	}
	if err := validRedisKey(key); err != nil {
		return err
	}
	ctx, cancel := redisCtx()
	defer cancel()
	err = cl.Persist(ctx, key).Err()
	s.audit(sid, "Redis: removed the TTL of "+key, err)
	return err
}

// RedisFlush empties the database the session is connected to (only that one: never every database, and never FLUSHALL).
func (s *ServerService) RedisFlush(sid string) error {
	cl, err := s.redisOf(sid)
	if err != nil {
		return err
	}
	ctx, cancel := redisCtx()
	defer cancel()
	err = cl.FlushDB(ctx).Err()
	s.audit(sid, "Redis: emptied the database", err)
	return err
}

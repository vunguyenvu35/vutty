package usecase

import (
	"testing"

	"github.com/alicebob/miniredis/v2"
)

func TestRedisSetStringCreatesAndKeepsTTL(t *testing.T) {
	mr := miniredis.RunT(t)
	s, sid := newRedisTestSessionFor(t, mr)
	if err := s.RedisSetString(sid, "a", "1"); err != nil {
		t.Fatalf("RedisSetString: %v", err)
	}
	if v, _ := mr.Get("a"); v != "1" {
		t.Fatalf("a = %q, want 1", v)
	}
	mr.SetTTL("a", 30_000_000_000) // 30s, in nanoseconds (time.Duration)
	if err := s.RedisSetString(sid, "a", "2"); err != nil {
		t.Fatalf("RedisSetString (overwrite): %v", err)
	}
	if v, _ := mr.Get("a"); v != "2" {
		t.Fatalf("a = %q, want 2", v)
	}
	if ttl := mr.TTL("a"); ttl <= 0 {
		t.Fatalf("TTL was cleared by an overwrite, want it kept: %v", ttl)
	}
}

func TestRedisHashSetAndDel(t *testing.T) {
	mr := miniredis.RunT(t)
	s, sid := newRedisTestSessionFor(t, mr)
	if err := s.RedisHashSet(sid, "h", "f1", "v1"); err != nil {
		t.Fatalf("RedisHashSet: %v", err)
	}
	if v := mr.HGet("h", "f1"); v != "v1" {
		t.Fatalf("h.f1 = %q, want v1", v)
	}
	if err := s.RedisHashDel(sid, "h", "f1"); err != nil {
		t.Fatalf("RedisHashDel: %v", err)
	}
	if mr.Exists("h") {
		t.Fatal("hash still exists after its only field was deleted")
	}
}

func TestRedisSetAddAndRem(t *testing.T) {
	mr := miniredis.RunT(t)
	s, sid := newRedisTestSessionFor(t, mr)
	if err := s.RedisSetAdd(sid, "s", "m1"); err != nil {
		t.Fatalf("RedisSetAdd: %v", err)
	}
	if ok, _ := mr.IsMember("s", "m1"); !ok {
		t.Fatal("m1 was not added")
	}
	if err := s.RedisSetRem(sid, "s", "m1"); err != nil {
		t.Fatalf("RedisSetRem: %v", err)
	}
	if ok, _ := mr.IsMember("s", "m1"); ok {
		t.Fatal("m1 was not removed")
	}
}

func TestRedisZAddAndRem(t *testing.T) {
	mr := miniredis.RunT(t)
	s, sid := newRedisTestSessionFor(t, mr)
	if err := s.RedisZAdd(sid, "z", "m1", 4.5); err != nil {
		t.Fatalf("RedisZAdd: %v", err)
	}
	if score, _ := mr.ZScore("z", "m1"); score != 4.5 {
		t.Fatalf("score = %v, want 4.5", score)
	}
	if err := s.RedisZRem(sid, "z", "m1"); err != nil {
		t.Fatalf("RedisZRem: %v", err)
	}
	if ok, _ := mr.ZRem("z", "m1"); ok {
		t.Fatal("m1 was still in the sorted set")
	}
}

func TestRedisDelete(t *testing.T) {
	mr := miniredis.RunT(t)
	mr.Set("a", "1")
	mr.Set("b", "2")
	mr.Set("c", "3")
	s, sid := newRedisTestSessionFor(t, mr)
	n, err := s.RedisDelete(sid, []string{"a", "b"})
	if err != nil {
		t.Fatalf("RedisDelete: %v", err)
	}
	if n != 2 {
		t.Fatalf("deleted %d, want 2", n)
	}
	if mr.Exists("a") || mr.Exists("b") || !mr.Exists("c") {
		t.Fatal("the wrong keys were deleted")
	}
	if _, err := s.RedisDelete(sid, nil); err == nil {
		t.Fatal("expected an error deleting no keys")
	}
	if _, err := s.RedisDelete(sid, []string{""}); err == nil {
		t.Fatal("expected an error deleting an empty key name")
	}
}

func TestRedisExpireAndPersist(t *testing.T) {
	mr := miniredis.RunT(t)
	mr.Set("a", "1")
	s, sid := newRedisTestSessionFor(t, mr)
	if err := s.RedisExpire(sid, "a", 60); err != nil {
		t.Fatalf("RedisExpire: %v", err)
	}
	if ttl := mr.TTL("a"); ttl <= 0 {
		t.Fatalf("TTL = %v, want > 0", ttl)
	}
	if err := s.RedisExpire(sid, "a", 0); err == nil {
		t.Fatal("expected an error for a zero TTL")
	}
	if err := s.RedisExpire(sid, "a", redisMaxTTL+1); err == nil {
		t.Fatal("expected an error for a TTL that is too large")
	}
	if err := s.RedisPersist(sid, "a"); err != nil {
		t.Fatalf("RedisPersist: %v", err)
	}
	if ttl := mr.TTL("a"); ttl != 0 {
		t.Fatalf("TTL = %v after Persist, want 0 (none)", ttl)
	}
}

func TestRedisFlushEmptiesOnlyThisDB(t *testing.T) {
	mr := miniredis.RunT(t)
	mr.Set("a", "1")
	mr.Select(1)
	mr.Set("other-db-key", "1")
	mr.Select(0)
	s, sid := newRedisTestSessionFor(t, mr)
	if err := s.RedisFlush(sid); err != nil {
		t.Fatalf("RedisFlush: %v", err)
	}
	if mr.Exists("a") {
		t.Fatal("the key is still there after FlushDB")
	}
	mr.Select(1)
	if !mr.Exists("other-db-key") {
		t.Fatal("FlushDB must not have touched another database")
	}
}

func TestRedisWritesRefuseBeforeAnySession(t *testing.T) {
	s := NewServerService(nil)
	if err := s.RedisSetString("nope", "k", "v"); err == nil {
		t.Fatal("expected a not-connected error")
	}
	if _, err := s.RedisDelete("nope", []string{"k"}); err == nil {
		t.Fatal("expected a not-connected error")
	}
	if err := s.RedisExpire("nope", "k", 60); err == nil {
		t.Fatal("expected a not-connected error")
	}
	if err := s.RedisFlush("nope"); err == nil {
		t.Fatal("expected a not-connected error")
	}
}

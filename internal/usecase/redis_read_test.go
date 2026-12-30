package usecase

import (
	"fmt"
	"sort"
	"strings"
	"testing"

	"github.com/alicebob/miniredis/v2"
)

// newRedisTestSession starts a fresh miniredis server, connects a session to it (straight TCP, no SSH), and returns its sid.
func newRedisTestSession(t *testing.T) (*ServerService, string) {
	t.Helper()
	return newRedisTestSessionFor(t, miniredis.RunT(t))
}

// newRedisTestSessionFor is newRedisTestSession, but against a miniredis the caller already seeded and controls.
func newRedisTestSessionFor(t *testing.T, mr *miniredis.Miniredis) (*ServerService, string) {
	t.Helper()
	s := &ServerService{c: &Core{}, sessions: map[string]*serverSession{}}
	sess := &serverSession{hostID: "x", label: "test", stop: make(chan struct{})}
	if _, err := s.connectRedis(sess, nil, mr.Addr(), "", "", false, 0); err != nil {
		t.Fatalf("connectRedis: %v", err)
	}
	sid := "sid1"
	s.sessions[sid] = sess
	return s, sid
}

func TestRedisConnectReportsStandaloneMode(t *testing.T) {
	mr := miniredis.RunT(t)
	s := &ServerService{sessions: map[string]*serverSession{}}
	sess := &serverSession{hostID: "x", label: "test", stop: make(chan struct{})}
	info, err := s.connectRedis(sess, nil, mr.Addr(), "", "", false, 0)
	if err != nil {
		t.Fatalf("connectRedis: %v", err)
	}
	if info.Mode != "standalone" {
		t.Fatalf("mode = %q, want standalone", info.Mode)
	}
	if sess.redis == nil || sess.redis.client == nil {
		t.Fatal("session has no open Redis client after connecting")
	}
}

func TestRedisConnectRefusesBadAddress(t *testing.T) {
	s := &ServerService{sessions: map[string]*serverSession{}}
	sess := &serverSession{hostID: "x", label: "test", stop: make(chan struct{})}
	for _, bad := range []string{"", "no-port", "host:", "host:999999", "host:-1"} {
		if _, err := s.connectRedis(sess, nil, bad, "", "", false, 0); err == nil {
			t.Fatalf("address %q: expected an error", bad)
		}
	}
}

func TestTestRedisConnSucceedsAndClosesAfterward(t *testing.T) {
	mr := miniredis.RunT(t)
	s := &ServerService{sessions: map[string]*serverSession{}}
	info, err := s.TestRedisConn(mr.Addr(), "", "", false, 0)
	if err != nil {
		t.Fatalf("TestRedisConn: %v", err)
	}
	if info.Mode != "standalone" {
		t.Fatalf("mode = %q, want standalone", info.Mode)
	}
	if len(s.sessions) != 0 {
		t.Fatalf("TestRedisConn must not create a session; got %d", len(s.sessions))
	}
}

func TestTestRedisConnRefusesBadAddress(t *testing.T) {
	s := &ServerService{sessions: map[string]*serverSession{}}
	if _, err := s.TestRedisConn("not-an-address", "", "", false, 0); err == nil {
		t.Fatal("expected an error for a bad address")
	}
}

func TestTestRedisConnReportsAnUnreachableServer(t *testing.T) {
	s := &ServerService{sessions: map[string]*serverSession{}}
	if _, err := s.TestRedisConn("127.0.0.1:1", "", "", false, 0); err == nil {
		t.Fatal("expected an error for a server that refuses the connection")
	}
}

func TestRedisOverviewReadsInfoAndDBSize(t *testing.T) {
	mr := miniredis.RunT(t)
	mr.Set("a", "1")
	mr.Set("b", "2")
	s, sid := newRedisTestSessionFor(t, mr)
	ov, err := s.RedisOverview(sid)
	if err != nil {
		t.Fatalf("RedisOverview: %v", err)
	}
	if ov.DBSize != 2 {
		t.Fatalf("DBSize = %d, want 2", ov.DBSize)
	}
	if ov.Mode != "standalone" {
		t.Fatalf("Mode = %q, want standalone", ov.Mode)
	}
}

func TestRedisKeysListsAndPages(t *testing.T) {
	mr := miniredis.RunT(t)
	for i := 0; i < 5; i++ {
		mr.Set("k"+string(rune('a'+i)), "v")
	}
	s, sid := newRedisTestSessionFor(t, mr)
	seen := map[string]bool{}
	cursor := ""
	for {
		list, err := s.RedisKeys(sid, "", cursor, 2)
		if err != nil {
			t.Fatalf("RedisKeys: %v", err)
		}
		for _, r := range list.Rows {
			seen[r.Key] = true
			if r.Type != "string" {
				t.Fatalf("key %q type = %q, want string", r.Key, r.Type)
			}
			if r.TTLSec != -1 {
				t.Fatalf("key %q ttl = %d, want -1 (no expiry)", r.Key, r.TTLSec)
			}
		}
		if list.Cursor == "" {
			break
		}
		cursor = list.Cursor
	}
	if len(seen) != 5 {
		t.Fatalf("saw %d distinct keys, want 5: %v", len(seen), seen)
	}
}

func TestRedisKeysRefusesBadPattern(t *testing.T) {
	s, sid := newRedisTestSession(t)
	bad := string(make([]byte, 300))
	if _, err := s.RedisKeys(sid, bad, "", 10); err == nil {
		t.Fatal("expected a pattern-too-long error")
	}
}

func TestRedisValueByType(t *testing.T) {
	mr := miniredis.RunT(t)
	mr.Set("str", "hello")
	mr.HSet("h", "f1", "v1", "f2", "v2")
	mr.Push("l", "x", "y")
	mr.SetAdd("s", "m1", "m2")
	mr.ZAdd("z", 1, "a")
	mr.ZAdd("z", 2, "b")
	s, sid := newRedisTestSessionFor(t, mr)

	str, err := s.RedisValue(sid, "str")
	if err != nil || str.Type != "string" || str.String != "hello" {
		t.Fatalf("string value: %+v, err=%v", str, err)
	}
	h, err := s.RedisValue(sid, "h")
	if err != nil || h.Type != "hash" || len(h.Hash) != 2 || h.Hash["f1"] != "v1" {
		t.Fatalf("hash value: %+v, err=%v", h, err)
	}
	l, err := s.RedisValue(sid, "l")
	if err != nil || l.Type != "list" || len(l.List) != 2 {
		t.Fatalf("list value: %+v, err=%v", l, err)
	}
	set, err := s.RedisValue(sid, "s")
	if err != nil || set.Type != "set" || len(set.Set) != 2 {
		t.Fatalf("set value: %+v, err=%v", set, err)
	}
	z, err := s.RedisValue(sid, "z")
	if err != nil || z.Type != "zset" || len(z.ZSet) != 2 {
		t.Fatalf("zset value: %+v, err=%v", z, err)
	}
	if _, err := s.RedisValue(sid, "does-not-exist"); err == nil {
		t.Fatal("expected an error for a missing key")
	}
}

func TestRedisRefusesBeforeAnySession(t *testing.T) {
	s := NewServerService(nil)
	if _, err := s.RedisOverview("nope"); err == nil {
		t.Fatal("expected a not-connected error")
	}
	if _, err := s.RedisKeys("nope", "", "", 10); err == nil {
		t.Fatal("expected a not-connected error")
	}
	if _, err := s.RedisValue("nope", "k"); err == nil {
		t.Fatal("expected a not-connected error")
	}
}

func TestParseRedisOverviewKeepsInfoSectionsInOrderAndNamesAFork(t *testing.T) {
	info := "# Server\r\nredis_version:7.2.4\r\nserver_name:valkey\r\nvalkey_version:8.2.0\r\nuptime_in_seconds:90\r\n\r\n" +
		"# Memory\r\nused_memory:100\r\nmaxmemory:1000\r\nmaxmemory_human:1000B\r\n\r\n# Modules\r\n\r\n# Keyspace\r\ndb0:keys=3,expires=1,avg_ttl=0\r\n"
	o := parseRedisOverview(info, 3)
	if o.ServerName != "valkey" || o.ServerVersion != "8.2.0" || o.MaxMemory != 1000 || o.MaxMemoryHuman != "1000B" {
		t.Fatalf("overview = %+v, want valkey 8.2.0 with a 1000-byte limit", o)
	}
	var names []string
	for _, s := range o.Sections {
		names = append(names, s.Name)
	}
	if strings.Join(names, ",") != "Server,Memory,Modules,Keyspace" {
		t.Fatalf("sections = %v, want Server,Memory,Modules,Keyspace in order", names)
	}
	if len(o.Sections[2].Fields) != 0 || o.Sections[3].Fields[0] != (RedisInfoField{Key: "db0", Value: "keys=3,expires=1,avg_ttl=0"}) {
		t.Fatalf("Modules/Keyspace = %+v / %+v", o.Sections[2], o.Sections[3])
	}
	if p := parseRedisOverview("redis_version:7\r\n", 0); p.ServerName != "" || p.ServerVersion != "" || len(p.Sections) != 1 {
		t.Fatalf("plain Redis with no header = %+v, want no fork name and one section", p)
	}
}

// a filter that matches few keys of a big keyspace must still find them: one page of no match is not the end
func TestRedisKeysFindsARareMatchAndSearchesPlainTextAsPartOfAName(t *testing.T) {
	mr := miniredis.RunT(t)
	for i := 0; i < 3000; i++ {
		mr.Set(fmt.Sprintf("noise:%04d", i), "v")
	}
	const want = "fe:recruiter:seoMetavi:e7afc74cfa04f283a540604ea21c3461"
	mr.Set(want, "v")
	mr.Set("fe:other:e7afc74c-copy", "v")
	s, sid := newRedisTestSessionFor(t, mr)

	all := func(pattern string) []string {
		var got []string
		cursor := ""
		for i := 0; ; i++ {
			if i > 100 {
				t.Fatalf("%q: still paging after 100 calls", pattern)
			}
			list, err := s.RedisKeys(sid, pattern, cursor, 200)
			if err != nil {
				t.Fatalf("%q: %v", pattern, err)
			}
			for _, r := range list.Rows {
				got = append(got, r.Key)
			}
			if list.Cursor == "" {
				return got
			}
			cursor = list.Cursor
		}
	}

	if got := all("*e7afc74cfa04*"); len(got) != 1 || got[0] != want {
		t.Fatalf("glob search = %v, want just %q", got, want)
	}
	first, err := s.RedisKeys(sid, want, "", 200)
	if err != nil || len(first.Rows) == 0 || first.Rows[0].Key != want {
		t.Fatalf("whole name, first page = %+v (err %v), want %q first", first.Rows, err, want)
	}
	got := all("e7afc74c")
	sort.Strings(got)
	if strings.Join(got, ",") != "fe:other:e7afc74c-copy,"+want {
		t.Fatalf("plain-text search = %v, want both keys holding it, each once", got)
	}
	if got := all(want); len(got) != 1 {
		t.Fatalf("whole name search = %v, want the key once (not again from the scan)", got)
	}
	if got := all("no-such-text"); len(got) != 0 {
		t.Fatalf("no match = %v", got)
	}
}

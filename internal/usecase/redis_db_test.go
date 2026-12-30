package usecase

import (
	"strings"
	"testing"

	"github.com/alicebob/miniredis/v2"
)

// SELECT down a pooled client would move one connection only; switching rebuilds the client, so every later command,
// whichever pooled connection runs it, sees the database picked.
func TestRedisSelectDBMovesTheWholeSessionNotOneConnection(t *testing.T) {
	mr := miniredis.RunT(t)
	mr.Select(5)
	_ = mr.Set("in5", "x")
	mr.Select(0)
	_ = mr.Set("in0", "y")
	s, sid := newRedisTestSessionFor(t, mr)

	info, err := s.RedisSelectDB(sid, 5)
	if err != nil || info.DB != 5 {
		t.Fatalf("RedisSelectDB = %+v, %v", info, err)
	}
	for i := 0; i < 20; i++ { // many calls, so several pooled connections take part
		list, err := s.RedisKeys(sid, "", "", 100)
		if err != nil {
			t.Fatal(err)
		}
		if len(list.Rows) != 1 || list.Rows[0].Key != "in5" {
			t.Fatalf("call %d saw %+v, want only in5", i, list.Rows)
		}
	}
	dbs, err := s.RedisDatabases(sid)
	if err != nil || dbs.Current != 5 || dbs.Count < 16 {
		t.Fatalf("RedisDatabases = %+v, %v", dbs, err)
	}
}

func TestRedisDatabasesListsTheOnesHoldingKeys(t *testing.T) {
	got := parseRedisKeyspace("# Keyspace\r\ndb0:keys=752,expires=700,avg_ttl=1\r\ndb5:keys=3,expires=0,avg_ttl=0\r\n")
	if len(got) != 2 || got[0] != (RedisDB{Index: 0, Keys: 752, Expires: 700}) || got[1] != (RedisDB{Index: 5, Keys: 3}) {
		t.Fatalf("parseRedisKeyspace = %+v", got)
	}
}

func TestRedisSelectDBRefusesAnImpossibleDatabaseAndKeepsTheSession(t *testing.T) {
	s, sid := newRedisTestSession(t)
	if _, err := s.RedisSelectDB(sid, -1); err == nil {
		t.Fatal("database -1 was accepted")
	}
	if _, err := s.RedisSelectDB(sid, 9999); err == nil {
		t.Fatal("database 9999 was accepted")
	}
	if dbs, err := s.RedisDatabases(sid); err != nil || dbs.Current != 0 {
		t.Fatalf("after refusals: %+v, %v", dbs, err)
	}
}

func TestRedisCLISelectSwitchesTheTabAndRefusesConnectionBreakers(t *testing.T) {
	mr := miniredis.RunT(t)
	mr.Select(5)
	_ = mr.Set("in5", "x")
	s, sid := newRedisTestSessionFor(t, mr)

	res, err := s.RedisCommand(sid, "select 5")
	if err != nil || res.SwitchedDB == nil || *res.SwitchedDB != 5 || !strings.HasPrefix(res.Output, "OK") {
		t.Fatalf("select 5 = %+v, %v", res, err)
	}
	for i := 0; i < 10; i++ {
		if r, _ := s.RedisCommand(sid, "GET in5"); r.Output != "x" {
			t.Fatalf("GET after select, call %d = %q", i, r.Output)
		}
	}
	if r, _ := s.RedisCommand(sid, "select nope"); !strings.HasPrefix(r.Output, "(error)") || r.SwitchedDB != nil {
		t.Fatalf("select nope = %+v", r)
	}
	for _, cmd := range []string{"MULTI", "subscribe ch", "MONITOR", "AUTH x", "reset"} {
		r, err := s.RedisCommand(sid, cmd)
		if err != nil || !strings.Contains(r.Output, "is not run here") {
			t.Fatalf("%s = %+v, %v", cmd, r, err)
		}
	}
	if r, _ := s.RedisCommand(sid, "GET in5"); r.Output != "x" { // nothing above broke the pool
		t.Fatalf("GET at the end = %q", r.Output)
	}
}

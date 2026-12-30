package usecase

import (
	"os"
	"path/filepath"
	"sort"
	"testing"
	"time"

	"github.com/alicebob/miniredis/v2"
)

func TestRedisExportImportRoundTripsEveryType(t *testing.T) {
	src := miniredis.RunT(t)
	s, sid := newRedisTestSessionFor(t, src)
	src.Set("app:s", "hello")
	src.SetTTL("app:s", 90*time.Second)
	src.HSet("app:h", "f1", "v1", "f2", "v2")
	src.Push("app:l", "a", "b", "c")
	src.SAdd("app:set", "x", "y")
	src.ZAdd("app:z", 1.5, "m1")
	src.ZAdd("app:z", 3, "m2")
	src.Set("other", "not exported")

	exp, err := s.RedisExport(sid, "app:*")
	if err != nil {
		t.Fatalf("RedisExport: %v", err)
	}
	if len(exp.Entries) != 5 || exp.Truncated || exp.Skipped != 0 {
		t.Fatalf("export = %d entries, truncated %v, skipped %d; want 5, false, 0", len(exp.Entries), exp.Truncated, exp.Skipped)
	}
	byKey := map[string]RedisKeyData{}
	for _, e := range exp.Entries {
		byKey[e.Key] = e
	}
	if e := byKey["app:s"]; e.String != "hello" || e.TTLSec < 89 || e.TTLSec > 90 {
		t.Fatalf("app:s exported as %+v, want hello with a TTL of about 90s", e)
	}
	if e := byKey["app:l"]; len(e.List) != 3 || e.List[0] != "a" || e.List[2] != "c" {
		t.Fatalf("app:l exported as %v, want [a b c] in order", e.List)
	}

	dst := miniredis.RunT(t)
	d, dsid := newRedisTestSessionFor(t, dst)
	imp, err := d.RedisImport(dsid, exp.Entries, false)
	if err != nil {
		t.Fatalf("RedisImport: %v", err)
	}
	if imp.Imported != 5 || imp.Failed != 0 || imp.Skipped != 0 {
		t.Fatalf("import = %+v, want 5 imported", imp)
	}
	if v, _ := dst.Get("app:s"); v != "hello" {
		t.Fatalf("app:s = %q after import", v)
	}
	if ttl := dst.TTL("app:s"); ttl <= 0 {
		t.Fatal("app:s lost its TTL on import")
	}
	if v := dst.HGet("app:h", "f2"); v != "v2" {
		t.Fatalf("app:h.f2 = %q after import", v)
	}
	if l, _ := dst.List("app:l"); len(l) != 3 || l[1] != "b" {
		t.Fatalf("app:l = %v after import", l)
	}
	m, _ := dst.Members("app:set")
	sort.Strings(m)
	if len(m) != 2 || m[0] != "x" {
		t.Fatalf("app:set = %v after import", m)
	}
	if sc, _ := dst.ZScore("app:z", "m1"); sc != 1.5 {
		t.Fatalf("app:z m1 score = %v after import", sc)
	}
	if dst.Exists("other") {
		t.Fatal("a key outside the pattern was imported")
	}
}

func TestRedisImportSkipsOrReplacesExistingKeys(t *testing.T) {
	mr := miniredis.RunT(t)
	s, sid := newRedisTestSessionFor(t, mr)
	mr.Set("k", "old")
	in := []RedisKeyData{{Key: "k", Type: "string", TTLSec: -1, String: "new"}}

	res, err := s.RedisImport(sid, in, false)
	if err != nil || res.Skipped != 1 || res.Imported != 0 {
		t.Fatalf("import without replace = %+v, %v; want 1 skipped", res, err)
	}
	if v, _ := mr.Get("k"); v != "old" {
		t.Fatalf("k = %q, an import without replace overwrote it", v)
	}

	res, err = s.RedisImport(sid, in, true)
	if err != nil || res.Imported != 1 {
		t.Fatalf("import with replace = %+v, %v; want 1 imported", res, err)
	}
	if v, _ := mr.Get("k"); v != "new" {
		t.Fatalf("k = %q, want it replaced with new", v)
	}
}

func TestRedisImportReportsBadEntriesAndKeepsGoing(t *testing.T) {
	mr := miniredis.RunT(t)
	s, sid := newRedisTestSessionFor(t, mr)
	res, err := s.RedisImport(sid, []RedisKeyData{
		{Key: "", Type: "string", String: "x"},
		{Key: "emptyhash", Type: "hash"},
		{Key: "weird", Type: "stream"},
		{Key: "ok", Type: "string", String: "fine"},
	}, false)
	if err != nil {
		t.Fatalf("RedisImport: %v", err)
	}
	if res.Imported != 1 || res.Failed != 3 || len(res.Errors) != 3 {
		t.Fatalf("import = %+v, want 1 imported and 3 named failures", res)
	}
	if mr.Exists("emptyhash") {
		t.Fatal("a failed entry left a key behind")
	}
}

func TestRedisAddKeyRefusesAnExistingKey(t *testing.T) {
	mr := miniredis.RunT(t)
	s, sid := newRedisTestSessionFor(t, mr)
	if err := s.RedisAddKey(sid, RedisKeyData{Key: "q", Type: "list", List: []string{"1", "2"}, TTLSec: 60}); err != nil {
		t.Fatalf("RedisAddKey: %v", err)
	}
	if l, _ := mr.List("q"); len(l) != 2 {
		t.Fatalf("q = %v, want 2 items", l)
	}
	if mr.TTL("q") <= 0 {
		t.Fatal("q was added without its TTL")
	}
	if err := s.RedisAddKey(sid, RedisKeyData{Key: "q", Type: "string", String: "x"}); err == nil {
		t.Fatal("adding a key that exists succeeded, want it refused")
	}
	if l, _ := mr.List("q"); len(l) != 2 {
		t.Fatal("a refused add still changed the key")
	}
}

func TestRedisReadImportFileTakesAnExportOrABareArrayAndRefusesOtherJSON(t *testing.T) {
	s := &ServerService{c: &Core{}, sessions: map[string]*serverSession{}}
	dir := t.TempDir()
	write := func(name, body string) string {
		p := filepath.Join(dir, name)
		if err := os.WriteFile(p, []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
		return p
	}
	got, err := s.RedisReadImportFile(write("a.json", `{"format":"vutty-redis-export","version":1,"entries":[{"key":"k","type":"string","ttl_sec":-1,"string":"v"}]}`))
	if err != nil || len(got) != 1 || got[0].String != "v" {
		t.Fatalf("export file = %+v, %v; want the one key", got, err)
	}
	got, err = s.RedisReadImportFile(write("b.json", `[{"key":"k","type":"set","ttl_sec":5,"set":["a"]}]`))
	if err != nil || len(got) != 1 || got[0].Set[0] != "a" {
		t.Fatalf("bare array = %+v, %v; want the one key", got, err)
	}
	if _, err := s.RedisReadImportFile(write("c.json", `{"hosts":[]}`)); err == nil {
		t.Fatal("an unrelated JSON file was taken as an export")
	}
}

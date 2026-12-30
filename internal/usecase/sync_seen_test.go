package usecase

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"testing"
)

func TestTickNewSyncKinds(t *testing.T) {
	all := allSyncWhat()
	without := func(drop ...string) []string {
		return slices.DeleteFunc(slices.Clone(all), func(id string) bool { return slices.Contains(drop, id) })
	}
	cases := []struct {
		name       string
		what, seen []string
		want       []string
		changed    bool
	}{
		// a settings file from before SyncSeen, saved before Redis existed: Redis was never offered, so it is ticked;
		// Snippets was offered and unticked by its user, so it stays off
		{"old file, Redis never offered", without(syncSnippets, syncRedisConns), nil, without(syncSnippets), true},
		// the same, from before clusters too: both later kinds are new to this user
		{"old file, nothing later offered", without(syncClusters, syncRedisConns), nil, all, true},
		// an old file that has ticked a later kind has offered it: nothing to tick, only SyncSeen to note
		{"old file, all ticked", all, nil, all, true},
		// once seen, an unticked kind stays unticked on every later start
		{"seen and unticked stays off", without(syncRedisConns), all, without(syncRedisConns), false},
		// a kind a later version adds, on a machine that has seen everything else
		{"a kind added later", without(syncRedisConns), without(syncRedisConns), all, true},
	}
	for _, c := range cases {
		gotWhat, gotSeen, changed := tickNewSyncKinds(c.what, c.seen)
		if !slices.Equal(gotWhat, c.want) || !slices.Equal(gotSeen, all) || changed != c.changed {
			t.Errorf("%s: what = %v, seen = %v, changed = %v; want what %v, changed %v", c.name, gotWhat, gotSeen, changed, c.want, c.changed)
		}
	}
}

// What a machine updated from an older version sees, from its own settings.json: Redis connections is ticked on the
// first start, Snippets that its user had unticked stays off, and unticking Redis after that holds on the next start.
func TestAnOlderSettingsFileGetsNewSyncKindsTickedOnceAndKeepsWhatWasUnticked(t *testing.T) {
	dir := t.TempDir()
	data := filepath.Join(dir, "data")
	if err := os.MkdirAll(data, 0o700); err != nil {
		t.Fatal(err)
	}
	old := slices.DeleteFunc(allSyncWhat(), func(id string) bool { return id == syncSnippets || id == syncRedisConns })
	b, _ := json.Marshal(map[string]any{"theme": "dark", "sync_what": old}) // no sync_seen: written by an older version
	if err := os.WriteFile(filepath.Join(data, "settings.json"), b, 0o600); err != nil {
		t.Fatal(err)
	}

	c, err := testCore(t, dir, nil)
	if err != nil {
		t.Fatal(err)
	}
	what := c.syncWhat()
	if !slices.Contains(what, syncRedisConns) || slices.Contains(what, syncSnippets) {
		t.Fatalf("first start: Redis ticked, Snippets still off; got %v", what)
	}

	// the user unticks Redis connections; the next start leaves it so
	s := c.settings
	s.SyncWhat = slices.DeleteFunc(slices.Clone(s.SyncWhat), func(id string) bool { return id == syncRedisConns })
	if _, err := (&SettingsService{c: c}).Save(s); err != nil {
		t.Fatal(err)
	}
	c2, err := testCore(t, dir, nil)
	if err != nil {
		t.Fatal(err)
	}
	if got := c2.syncWhat(); slices.Contains(got, syncRedisConns) || slices.Contains(got, syncSnippets) {
		t.Fatalf("what the user unticked stays unticked: %v", got)
	}
}

// A first start, with no settings file at all, ticks everything, as before.
func TestAFirstStartTicksEverySyncKind(t *testing.T) {
	c, err := testCore(t, t.TempDir(), nil)
	if err != nil {
		t.Fatal(err)
	}
	if got := c.syncWhat(); !slices.Equal(got, allSyncWhat()) {
		t.Fatalf("got %v", got)
	}
}

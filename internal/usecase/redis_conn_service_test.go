package usecase

import (
	"testing"

	"github.com/alicebob/miniredis/v2"

	"vutty/internal/domain"
)

func TestRedisConnAddListUpdateDelete(t *testing.T) {
	h := newHarness(t).unlocked(t)

	rc, err := h.app.RedisConn.Add(RedisConnInput{Label: "prod cache", Addresses: "10.0.0.1:6379", Username: "app", Password: "s3cret", TLS: true, DB: 2})
	if err != nil {
		t.Fatalf("Add: %v", err)
	}
	if rc.SecretRef == "" {
		t.Fatal("expected a vault secret for the password")
	}
	if got := h.app.RedisConn.List(); len(got) != 1 || got[0].Label != "prod cache" {
		t.Fatalf("List: %+v", got)
	}

	updated, err := h.app.RedisConn.Update(rc.ID, RedisConnInput{Label: "cache (renamed)", Addresses: "10.0.0.1:6380", DB: 3})
	if err != nil {
		t.Fatalf("Update: %v", err)
	}
	if updated.Label != "cache (renamed)" || updated.Addresses != "10.0.0.1:6380" || updated.DB != 3 {
		t.Fatalf("got %+v", updated)
	}
	if updated.SecretRef != rc.SecretRef {
		t.Fatal("an empty password on Update must not touch the saved one")
	}

	if err := h.app.RedisConn.Delete(rc.ID); err != nil {
		t.Fatalf("Delete: %v", err)
	}
	if got := h.app.RedisConn.List(); len(got) != 0 {
		t.Fatalf("expected no connections left, got %+v", got)
	}
	if _, err := h.core.Vault.GetSecret(rc.SecretRef); err == nil {
		t.Fatal("expected the password to be gone from the vault too")
	}
}

func TestRedisConnAddRefusesBadInput(t *testing.T) {
	h := newHarness(t).unlocked(t)
	if _, err := h.app.RedisConn.Add(RedisConnInput{Label: "", Addresses: "10.0.0.1:6379"}); err == nil {
		t.Fatal("expected an error for an empty label")
	}
	if _, err := h.app.RedisConn.Add(RedisConnInput{Label: "x", Addresses: "not-an-address"}); err == nil {
		t.Fatal("expected an error for a bad address")
	}
	if _, err := h.app.RedisConn.Add(RedisConnInput{Label: "x", Addresses: "10.0.0.1:6379", DB: 99}); err == nil {
		t.Fatal("expected an error for an out-of-range db index")
	}
	if got := h.app.RedisConn.List(); len(got) != 0 {
		t.Fatalf("a refused Add must not leave a record behind: %+v", got)
	}
}

func TestOpenRedisConnConnectsDirectly(t *testing.T) {
	mr := miniredis.RunT(t)
	mr.Set("greeting", "hello")
	h := newHarness(t).unlocked(t)

	rc, err := h.app.RedisConn.Add(RedisConnInput{Label: "local", Addresses: mr.Addr()})
	if err != nil {
		t.Fatalf("Add: %v", err)
	}
	info, err := h.app.RedisConn.Open(rc.ID)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	if info.SID == "" {
		t.Fatal("expected a session id")
	}
	if info.Info.Mode != "standalone" {
		t.Fatalf("got mode %q, want standalone", info.Info.Mode)
	}
	l, err := h.app.Server.RedisKeys(info.SID, "", "", 10)
	if err != nil {
		t.Fatalf("RedisKeys on the opened connection: %v", err)
	}
	if len(l.Rows) != 1 || l.Rows[0].Key != "greeting" {
		t.Fatalf("got %+v, want the one seeded key", l.Rows)
	}
}

func TestOpenRedisConnRefusesUnknownID(t *testing.T) {
	h := newHarness(t).unlocked(t)
	if _, err := h.app.RedisConn.Open("no-such-id"); err == nil {
		t.Fatal("expected an error for an unknown connection")
	}
}

func TestRedisConnTestDialsTheTypedAddressWithoutSaving(t *testing.T) {
	mr := miniredis.RunT(t)
	h := newHarness(t).unlocked(t)

	info, err := h.app.RedisConn.Test(RedisConnInput{Addresses: mr.Addr()})
	if err != nil {
		t.Fatalf("Test: %v", err)
	}
	if info.Mode != "standalone" {
		t.Fatalf("got mode %q, want standalone", info.Mode)
	}
	if got := h.app.RedisConn.List(); len(got) != 0 {
		t.Fatalf("Test must not save anything; got %d connections", len(got))
	}
}

func TestRedisConnTestRefusesAnEmptyAddress(t *testing.T) {
	h := newHarness(t).unlocked(t)
	if _, err := h.app.RedisConn.Test(RedisConnInput{Addresses: " , "}); err == nil {
		t.Fatal("expected an error for an empty address list")
	}
}

func TestRedisConnTestReportsAnUnreachableServer(t *testing.T) {
	h := newHarness(t).unlocked(t)
	if _, err := h.app.RedisConn.Test(RedisConnInput{Addresses: "127.0.0.1:1"}); err == nil {
		t.Fatal("expected an error for a server that refuses the connection")
	}
}

// What goes out with a sync: Redis connections only when ticked, and their password, an ordinary vault password, only
// with Keys and passwords. What stays after it: an unticked kind keeps this machine's own copy.
func TestRedisConnectionsAreTickedApartAndTheirPasswordGoesWithKeys(t *testing.T) {
	d := domain.Data{RedisConns: []domain.RedisConn{{Label: "prod"}}}
	secrets := []domain.Secret{{Kind: domain.SecretPassword}, {Kind: domain.SecretKubeconfig}}
	out, sec := selectData(d, secrets, []string{syncHosts})
	if len(out.RedisConns) != 0 || len(sec) != 0 {
		t.Fatalf("not ticked, not sent: %+v %+v", out.RedisConns, sec)
	}
	out, sec = selectData(d, secrets, []string{syncRedisConns})
	if len(out.RedisConns) != 1 || len(sec) != 0 {
		t.Fatalf("Redis connections ticked, Keys not: the connection goes, its password does not: %+v %+v", out.RedisConns, sec)
	}
	out, sec = selectData(d, secrets, []string{syncRedisConns, syncKeys})
	if len(out.RedisConns) != 1 || len(sec) != 1 || sec[0].Kind != domain.SecretPassword {
		t.Fatalf("both ticked: the connection and its password go: %+v %+v", out.RedisConns, sec)
	}

	own := domain.Data{RedisConns: []domain.RedisConn{{Label: "mine"}}}
	merged := domain.Data{RedisConns: []domain.RedisConn{{Label: "theirs"}}}
	if kept, _ := keepUnticked(merged, own, nil, nil, []string{syncKeys}); kept.RedisConns[0].Label != "mine" {
		t.Fatalf("unticked: this machine keeps its own: %+v", kept.RedisConns)
	}
	if kept, _ := keepUnticked(merged, own, nil, nil, []string{syncRedisConns}); kept.RedisConns[0].Label != "theirs" {
		t.Fatalf("ticked: the merged ones are kept: %+v", kept.RedisConns)
	}
}

// End to end, two machines on one repository: a connection added on A reaches B with its password and opens there, an
// edit and a deletion follow it, and once B unticks Redis connections nothing more is taken or sent.
func TestARedisConnectionSyncsToAnotherMachineWithItsPasswordAndCanBeLeftOut(t *testing.T) {
	mr := miniredis.RunT(t)
	mr.RequireAuth("s3cret")
	remote := bareRepo(t)
	a := newHarness(t).unlocked(t)
	conn, err := a.app.RedisConn.Add(RedisConnInput{Label: "prod", Env: domain.EnvProd, Addresses: mr.Addr(), Password: "s3cret", DB: 2})
	if err != nil {
		t.Fatal(err)
	}
	if err := a.app.Sync.Configure(remote); err != nil {
		t.Fatal(err)
	}
	if err := a.app.Sync.SyncNow(); err != nil {
		t.Fatal(err)
	}

	b := newHarness(t)
	if err := b.app.Sync.Configure(remote); err != nil {
		t.Fatal(err)
	}
	if err := b.app.Sync.JoinExisting(masterPW); err != nil {
		t.Fatal(err)
	}
	got := b.app.RedisConn.List()
	if len(got) != 1 || got[0].ID != conn.ID || got[0].Label != "prod" || got[0].Env != domain.EnvProd || got[0].DB != 2 {
		t.Fatalf("the connection is on the other machine, as it was: %+v", got)
	}
	sess, err := b.app.RedisConn.Open(conn.ID) // the server asks for a password: it came with the connection
	if err != nil {
		t.Fatalf("the password did not come with the connection: %v", err)
	}
	if sess.Info.DB != 2 {
		t.Fatalf("opened on database %d, want 2", sess.Info.DB)
	}
	b.app.Server.Close(sess.SID)

	// an edit on A, then a deletion on A, reach B
	if _, err := a.app.RedisConn.Update(conn.ID, RedisConnInput{Label: "prod (renamed)", Env: domain.EnvProd, Addresses: mr.Addr(), DB: 2}); err != nil {
		t.Fatal(err)
	}
	if err := a.app.Sync.SyncNow(); err != nil {
		t.Fatal(err)
	}
	if err := b.app.Sync.SyncNow(); err != nil {
		t.Fatal(err)
	}
	if got := b.app.RedisConn.List(); len(got) != 1 || got[0].Label != "prod (renamed)" {
		t.Fatalf("the edit reached B: %+v", got)
	}
	if err := a.app.RedisConn.Delete(conn.ID); err != nil {
		t.Fatal(err)
	}
	if err := a.app.Sync.SyncNow(); err != nil {
		t.Fatal(err)
	}
	if err := b.app.Sync.SyncNow(); err != nil {
		t.Fatal(err)
	}
	if got := b.app.RedisConn.List(); len(got) != 0 {
		t.Fatalf("the deletion reached B: %+v", got)
	}

	// B leaves Redis connections out: a new one of A is not taken, one of B stays and is not sent
	setPrefs(t, b, func(s *Settings) { s.SyncWhat = []string{syncKeys, syncHosts} })
	if _, err := a.app.RedisConn.Add(RedisConnInput{Label: "from A", Addresses: mr.Addr()}); err != nil {
		t.Fatal(err)
	}
	if err := a.app.Sync.SyncNow(); err != nil {
		t.Fatal(err)
	}
	if _, err := b.app.RedisConn.Add(RedisConnInput{Label: "only on B", Addresses: mr.Addr()}); err != nil {
		t.Fatal(err)
	}
	if err := b.app.Sync.SyncNow(); err != nil {
		t.Fatal(err)
	}
	if got := b.app.RedisConn.List(); len(got) != 1 || got[0].Label != "only on B" {
		t.Fatalf("what is not ticked is not taken, and stays: %+v", got)
	}
	if err := a.app.Sync.SyncNow(); err != nil {
		t.Fatal(err)
	}
	for _, c := range a.app.RedisConn.List() {
		if c.Label == "only on B" {
			t.Fatal("what is not ticked is not sent")
		}
	}
}

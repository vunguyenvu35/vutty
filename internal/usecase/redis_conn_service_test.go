package usecase

import (
	"testing"

	"github.com/alicebob/miniredis/v2"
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

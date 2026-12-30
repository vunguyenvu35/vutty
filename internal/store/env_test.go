package store

import (
	"testing"

	"vutty/internal/domain"
)

func TestRenameEnvMovesEveryKindInOneGoAndSkipsTheRest(t *testing.T) {
	s, dir := open(t)
	h := mustHost(t, s, domain.Host{Hostname: "a", Env: "uat"})
	other := mustHost(t, s, domain.Host{Hostname: "b", Env: "qa"})
	gone := mustHost(t, s, domain.Host{Hostname: "c", Env: "uat"})
	if err := s.DeleteHost(gone.ID); err != nil {
		t.Fatal(err)
	}
	c, _ := s.SaveCluster(domain.Cluster{Label: "k", SecretRef: "x", Env: "uat"})
	r, _ := s.SaveRedisConn(domain.RedisConn{Label: "r", Addresses: "127.0.0.1:6379", Env: "uat"})
	n, err := s.RenameEnv("UAT", "Pre-Prod")
	if err != nil || n != 3 {
		t.Fatalf("%d %v", n, err)
	}
	re, err := Open(dir) // written to disk
	if err != nil {
		t.Fatal(err)
	}
	if x, _ := re.GetHost(h.ID); x.Env != "pre-prod" || !x.UpdatedAt.After(h.UpdatedAt) && !x.UpdatedAt.Equal(h.UpdatedAt) {
		t.Fatalf("host %+v", x)
	}
	if x, _ := re.GetHost(other.ID); x.Env != "qa" {
		t.Fatalf("other host changed: %q", x.Env)
	}
	if x, _ := re.GetCluster(c.ID); x.Env != "pre-prod" {
		t.Fatalf("cluster %q", x.Env)
	}
	if x, _ := re.GetRedisConn(r.ID); x.Env != "pre-prod" {
		t.Fatalf("redis %q", x.Env)
	}
	// removing takes the environment off
	if n, err := re.RenameEnv("pre-prod", ""); err != nil || n != 3 {
		t.Fatalf("%d %v", n, err)
	}
	if x, _ := re.GetHost(h.ID); x.Env != "" {
		t.Fatalf("host %q", x.Env)
	}
}

func TestRenameEnvRefusesBuiltinAndBadNames(t *testing.T) {
	s, _ := open(t)
	mustHost(t, s, domain.Host{Hostname: "a", Env: domain.EnvProd})
	for _, from := range []domain.Env{"", "prod", "production", "dev", "staging"} {
		if _, err := s.RenameEnv(from, "x"); err == nil {
			t.Errorf("renamed %q", from)
		}
	}
	if _, err := s.RenameEnv("uat", "a b"); err == nil {
		t.Error("bad target accepted")
	}
	if h := s.ListHosts(domain.HostFilter{}); h[0].Env != domain.EnvProd {
		t.Fatalf("%q", h[0].Env)
	}
}

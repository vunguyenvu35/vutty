package store

import (
	"testing"
	"time"

	"vutty/internal/domain"
)

func TestGroupsBelongToOnePage(t *testing.T) {
	s, _ := open(t)
	hg, err := s.SaveGroup(domain.Group{Name: "web"})
	if err != nil {
		t.Fatal(err)
	}
	rg, err := s.SaveGroup(domain.Group{Name: "caches", Kind: domain.GroupRedis})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.SaveGroup(domain.Group{Name: "x", Kind: "nope"}); err == nil {
		t.Fatal("unknown kind accepted")
	}
	if _, err := s.SaveGroup(domain.Group{Name: "sub", Kind: domain.GroupRedis, ParentID: hg.ID}); err == nil {
		t.Fatal("redis group under a hosts group accepted")
	}
	// an edit keeps the kind it was made with
	rg.Kind, rg.Name = domain.GroupHosts, "caches2"
	if rg, err = s.SaveGroup(rg); err != nil || rg.Kind != domain.GroupRedis {
		t.Fatalf("kind changed on edit: %v %q", err, rg.Kind)
	}
	if _, err := s.SaveHost(domain.Host{Label: "a", Hostname: "a", GroupID: rg.ID}); err == nil {
		t.Fatal("host put in a redis group")
	}
	if _, err := s.SaveRedisConn(domain.RedisConn{Label: "r", Addresses: "127.0.0.1:6379", GroupID: hg.ID}); err == nil {
		t.Fatal("redis connection put in a hosts group")
	}
	rc, err := s.SaveRedisConn(domain.RedisConn{Label: "r", Addresses: "127.0.0.1:6379", GroupID: rg.ID})
	if err != nil {
		t.Fatal(err)
	}
	// deleting a redis group keeps its connections, out of any group
	if err := s.DeleteGroup(rg.ID); err != nil {
		t.Fatal(err)
	}
	got, _ := s.GetRedisConn(rc.ID)
	if got.GroupID != "" {
		t.Fatalf("connection still in the deleted group: %q", got.GroupID)
	}
}

func TestSeparateGroupsOfOldData(t *testing.T) {
	now := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	d := domain.Data{
		Groups: []domain.Group{
			{Meta: domain.Meta{ID: "prod"}, Name: "prod"},                     // hosts and a cluster
			{Meta: domain.Meta{ID: "cache"}, Name: "cache"},                   // only redis
			{Meta: domain.Meta{ID: "child"}, Name: "child", ParentID: "prod"}, // only redis, under a mixed group
			{Meta: domain.Meta{ID: "empty"}, Name: "empty"},
		},
		Hosts:      []domain.Host{{Meta: domain.Meta{ID: "h"}, Label: "h", GroupID: "prod"}},
		Clusters:   []domain.Cluster{{Meta: domain.Meta{ID: "c"}, Label: "c", GroupID: "prod"}},
		RedisConns: []domain.RedisConn{{Meta: domain.Meta{ID: "r1"}, GroupID: "cache"}, {Meta: domain.Meta{ID: "r2"}, GroupID: "child"}},
	}
	if !domain.SeparateGroups(&d, now) {
		t.Fatal("nothing changed")
	}
	kind := map[string]domain.GroupKind{}
	byID := map[string]domain.Group{}
	for _, g := range d.Groups {
		kind[g.ID], byID[g.ID] = g.Kind, g
	}
	if kind["prod"] != domain.GroupHosts || kind["empty"] != domain.GroupHosts {
		t.Fatalf("hosts groups moved: %v", kind)
	}
	if kind["cache"] != domain.GroupRedis || d.RedisConns[0].GroupID != "cache" {
		t.Fatalf("redis-only group not moved: %v", kind)
	}
	if d.Hosts[0].GroupID != "prod" {
		t.Fatal("host moved")
	}
	cg := byID[d.Clusters[0].GroupID]
	if cg.Kind != domain.GroupClusters || cg.Name != "prod" || cg.ID == "prod" {
		t.Fatalf("cluster not moved to a k8s copy: %+v", cg)
	}
	ch := byID["child"]
	if ch.Kind != domain.GroupRedis || byID[ch.ParentID].Kind != domain.GroupRedis || byID[ch.ParentID].Name != "prod" {
		t.Fatalf("child not under a redis copy of its parent: %+v", ch)
	}
	if domain.SeparateGroups(&d, now) {
		t.Fatal("second run changed something")
	}
}

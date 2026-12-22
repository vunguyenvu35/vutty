package usecase

import (
	"testing"

	"github.com/alicebob/miniredis/v2"
)

func TestParseRedisNodeLine(t *testing.T) {
	cases := []struct {
		name string
		line string
		want RedisNode
	}{
		{
			name: "master with a slot range",
			line: "67ed2db8d677e59ec4a4cefb06858cf2a1a89fa1 127.0.0.1:30002@31002 master - 0 1426238316232 2 connected 5461-10922",
			want: RedisNode{ID: "67ed2db8d677e59ec4a4cefb06858cf2a1a89fa1", Address: "127.0.0.1:30002", Role: "master", MasterID: "", Slots: "5461-10922", Connected: true, Self: false},
		},
		{
			name: "replica, no slots, a hostname suffix on the address",
			line: "07c37dfeb235213a872192d90877d0cd55635b91 127.0.0.1:30004@31004,myhost slave e7d1eecce10fd6bb5eb35b9f99a514335d9ba9ca 0 1426238317239 4 connected",
			want: RedisNode{ID: "07c37dfeb235213a872192d90877d0cd55635b91", Address: "127.0.0.1:30004", Role: "replica", MasterID: "e7d1eecce10fd6bb5eb35b9f99a514335d9ba9ca", Slots: "", Connected: true, Self: false},
		},
		{
			name: "self, disconnected",
			line: "e7d1eecce10fd6bb5eb35b9f99a514335d9ba9ca 127.0.0.1:30001@31001 myself,master - 0 0 1 disconnected 0-5460",
			want: RedisNode{ID: "e7d1eecce10fd6bb5eb35b9f99a514335d9ba9ca", Address: "127.0.0.1:30001", Role: "master", MasterID: "", Slots: "0-5460", Connected: false, Self: true},
		},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			got, ok := parseRedisNodeLine(c.line)
			if !ok {
				t.Fatalf("parseRedisNodeLine refused a well-formed line")
			}
			if got != c.want {
				t.Fatalf("got %+v, want %+v", got, c.want)
			}
		})
	}
	if _, ok := parseRedisNodeLine("too short a line"); ok {
		t.Fatal("expected a malformed line to be refused")
	}
}

func TestRedisNodesRefusesOnStandalone(t *testing.T) {
	mr := miniredis.RunT(t)
	s, sid := newRedisTestSessionFor(t, mr)
	if _, err := s.RedisNodes(sid); err != errNotACluster {
		t.Fatalf("RedisNodes on a standalone connection: got %v, want errNotACluster", err)
	}
}

func TestRedisNodesParsesClusterNodesOutput(t *testing.T) {
	mr := miniredis.RunT(t)
	s, sid := newRedisTestSessionFor(t, mr)
	sess, err := s.get(sid)
	if err != nil {
		t.Fatalf("get: %v", err)
	}
	sess.redis.mode = "cluster" // miniredis's INFO cannot say cluster_enabled:1 itself

	nodes, err := s.RedisNodes(sid)
	if err != nil {
		t.Fatalf("RedisNodes: %v", err)
	}
	if len(nodes) != 1 {
		t.Fatalf("got %d nodes, want 1 (miniredis only ever reports itself)", len(nodes))
	}
	n := nodes[0]
	if n.Address != mr.Addr() || n.Role != "master" || !n.Self || !n.Connected || n.Slots != "0-16383" {
		t.Fatalf("unexpected node: %+v", n)
	}
}

func TestRedisOpenNode(t *testing.T) {
	mr := miniredis.RunT(t)
	mr.Set("a", "1")
	s, sid := newRedisTestSessionFor(t, mr)
	sess, err := s.get(sid)
	if err != nil {
		t.Fatalf("get: %v", err)
	}
	sess.redis.mode = "cluster"
	nodeID := "e7d1eecce10fd6bb5eb35b9f99a514335d9ba9ca" // miniredis's own hardcoded CLUSTER NODES id

	opened, err := s.RedisOpenNode(sid, nodeID)
	if err != nil {
		t.Fatalf("RedisOpenNode: %v", err)
	}
	nsid := opened.SID
	if nsid == "" || nsid == sid {
		t.Fatalf("expected a fresh session id, got %q", nsid)
	}
	if opened.Info.Mode == "" {
		t.Fatalf("expected RedisInfo to be filled in")
	}

	node, err := s.get(nsid)
	if err != nil {
		t.Fatalf("the node session was not registered: %v", err)
	}
	if node.client != nil {
		t.Fatal("a node sub-session must never own the parent's SSH client, or closing it would close the parent's")
	}

	l, err := s.RedisKeys(nsid, "", "", 10)
	if err != nil {
		t.Fatalf("RedisKeys on the node session: %v", err)
	}
	if len(l.Rows) != 1 || l.Rows[0].Key != "a" {
		t.Fatalf("got %+v, want the one seeded key", l.Rows)
	}

	if err := s.Close(nsid); err != nil {
		t.Fatalf("Close: %v", err)
	}
	if _, err := s.get(sid); err != nil {
		t.Fatalf("closing the node session must not affect the parent: %v", err)
	}
}

func TestRedisOpenNodeRefusesUnknownID(t *testing.T) {
	mr := miniredis.RunT(t)
	s, sid := newRedisTestSessionFor(t, mr)
	sess, err := s.get(sid)
	if err != nil {
		t.Fatalf("get: %v", err)
	}
	sess.redis.mode = "cluster"
	if _, err := s.RedisOpenNode(sid, "no-such-node"); err != errNodeNotFound {
		t.Fatalf("got %v, want errNodeNotFound", err)
	}
}

func TestRedisOpenNodeRefusesOnStandalone(t *testing.T) {
	mr := miniredis.RunT(t)
	s, sid := newRedisTestSessionFor(t, mr)
	if _, err := s.RedisOpenNode(sid, "anything"); err != errNotACluster {
		t.Fatalf("got %v, want errNotACluster", err)
	}
}

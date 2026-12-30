package usecase

import (
	"strings"

	"vutty/internal/domain"
)

// A Redis Cluster is read per node (CLUSTER NODES), never through go-redis's own ClusterClient: picking a node just opens
// a second, ordinary Redis connection straight to that node's own address, reusing the dial path (through the panel's SSH
// connection, or straight) the parent session already has. Keys, values and writes then work against it exactly as they
// do against a standalone connection — there is no cluster-aware client to keep in step.

// RedisNode is one line of CLUSTER NODES.
type RedisNode struct {
	ID        string `json:"id"`
	Address   string `json:"address"`
	Role      string `json:"role"` // "master" or "replica"
	MasterID  string `json:"master_id"`
	Slots     string `json:"slots"`
	Connected bool   `json:"connected"`
	Self      bool   `json:"self"`
}

// parseRedisNodeLine reads one line of CLUSTER NODES: "<id> <ip:port@cport[,extra]> <flags> <master> <ping> <pong> <epoch>
// <link-state> <slot>...".
func parseRedisNodeLine(line string) (RedisNode, bool) {
	f := strings.Fields(line)
	if len(f) < 8 {
		return RedisNode{}, false
	}
	addr := f[1]
	if i := strings.IndexByte(addr, '@'); i >= 0 {
		addr = addr[:i]
	}
	if i := strings.IndexByte(addr, ','); i >= 0 {
		addr = addr[:i]
	}
	flags := f[2]
	role := "replica"
	if strings.Contains(flags, "master") {
		role = "master"
	}
	master := f[3]
	if master == "-" {
		master = ""
	}
	slots := ""
	if len(f) > 8 {
		slots = strings.Join(f[8:], " ")
	}
	return RedisNode{
		ID:        f[0],
		Address:   addr,
		Role:      role,
		MasterID:  master,
		Slots:     slots,
		Connected: f[7] == "connected",
		Self:      strings.Contains(flags, "myself"),
	}, true
}

// redisStateOf returns the session's open Redis connection (its mode included), or an error the tab shows as "not
// connected yet".
func (s *ServerService) redisStateOf(sid string) (*serverSession, *redisState, error) {
	sess, err := s.get(sid)
	if err != nil {
		return nil, nil, err
	}
	sess.rmu.Lock()
	rs := sess.redis
	sess.rmu.Unlock()
	if rs == nil || rs.client == nil {
		return nil, nil, errNotConnectedToRedis
	}
	return sess, rs, nil
}

// RedisNodes lists a cluster's shards. It refuses with a plain error on a standalone connection, rather than an empty
// table that looks like a cluster with nothing in it.
func (s *ServerService) RedisNodes(sid string) ([]RedisNode, error) {
	_, rs, err := s.redisStateOf(sid)
	if err != nil {
		return nil, err
	}
	if rs.mode != "cluster" {
		return nil, errNotACluster
	}
	ctx, cancel := redisCtx()
	defer cancel()
	txt, err := rs.client.ClusterNodes(ctx).Result()
	if err != nil {
		return nil, err
	}
	var nodes []RedisNode
	for _, line := range strings.Split(strings.TrimSpace(txt), "\n") {
		if line == "" {
			continue
		}
		if n, ok := parseRedisNodeLine(line); ok {
			nodes = append(nodes, n)
		}
	}
	return nodes, nil
}

// RedisNodeSession is a cluster node's own connection: a session id every other Redis call works with exactly like the
// top-level one, plus what connecting answered.
type RedisNodeSession struct {
	SID  string    `json:"sid"`
	Info RedisInfo `json:"info"`
}

// RedisOpenNode opens a second, independent Redis connection straight to one cluster node's own address (through the
// same dial path the parent session uses). The returned session is closed like any other, with ServerService.Close;
// closing it never touches the parent session's own connection (the SSH client dialed through, if any, is only ever
// borrowed, never owned, by the new one).
func (s *ServerService) RedisOpenNode(sid, nodeID string) (RedisNodeSession, error) {
	sess, rs, err := s.redisStateOf(sid)
	if err != nil {
		return RedisNodeSession{}, err
	}
	if rs.mode != "cluster" {
		return RedisNodeSession{}, errNotACluster
	}
	nodes, err := s.RedisNodes(sid)
	if err != nil {
		return RedisNodeSession{}, err
	}
	addr := ""
	for _, n := range nodes {
		if n.ID == nodeID {
			addr = n.Address
			break
		}
	}
	if addr == "" {
		return RedisNodeSession{}, errNodeNotFound
	}
	node := &serverSession{hostID: sess.hostID, label: sess.label + " (" + addr + ")", stop: make(chan struct{})}
	info, err := s.connectRedis(node, sess.client, addr, rs.username, rs.password, rs.tls, 0)
	if err != nil {
		return RedisNodeSession{}, err
	}
	nsid := domain.NewID()
	s.mu.Lock()
	s.sessions[nsid] = node
	s.mu.Unlock()
	return RedisNodeSession{SID: nsid, Info: info}, nil
}

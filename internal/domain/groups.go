package domain

import (
	"fmt"
	"time"
)

// GroupKind says which page a group belongs to. Each page (hosts, Kubernetes clusters, Redis connections, S3 storages) has
// groups of its own: a group made on one page is never listed, or picked, on another.
type GroupKind string

const (
	GroupHosts    GroupKind = ""      // the Hosts page (the kind of every group made before kinds existed)
	GroupClusters GroupKind = "k8s"   // the Kubernetes page
	GroupRedis    GroupKind = "redis" // the Redis page
	GroupS3       GroupKind = "s3"    // the S3 page
)

// Valid reports whether k is one of the known kinds.
func (k GroupKind) Valid() bool {
	switch k {
	case GroupHosts, GroupClusters, GroupRedis, GroupS3:
		return true
	}
	return false
}

func (k GroupKind) String() string {
	if k == GroupHosts {
		return "hosts"
	}
	return string(k)
}

// ErrGroupKind is returned when a record is put in a group of another page.
func ErrGroupKind(want, got GroupKind) error {
	return fmt.Errorf("the group belongs to the %s page, not the %s page", got, want)
}

// SeparateGroups gives each page its own groups in data written before groups had a kind, when all pages shared the groups
// of the Hosts page. A group used only by the records of one other page (and by none of the hosts) moves to that page; a
// group used by several pages is copied for each other page, with its parents, and those records move to the copy. Empty
// groups stay on the Hosts page, and so does a group whose subtree mixes kinds once a child group has moved. It reports
// whether anything changed; what it changes gets the time now, so the change wins over an older copy in a sync.
func SeparateGroups(d *Data, now time.Time) bool {
	idx := map[string]int{}
	for i, g := range d.Groups {
		if !g.Deleted() {
			idx[g.ID] = i
		}
	}
	// which kinds use each group, its subtree included
	uses := map[string]map[GroupKind]bool{}
	mark := func(gid string, k GroupKind) {
		for n := 0; gid != "" && n < 64; n++ {
			i, ok := idx[gid]
			if !ok {
				return
			}
			if uses[gid] == nil {
				uses[gid] = map[GroupKind]bool{}
			}
			uses[gid][k] = true
			gid = d.Groups[i].ParentID
		}
	}
	for _, h := range d.Hosts {
		if !h.Deleted() {
			mark(h.GroupID, GroupHosts)
		}
	}
	for _, x := range d.Clusters {
		if !x.Deleted() {
			mark(x.GroupID, GroupClusters)
		}
	}
	for _, x := range d.RedisConns {
		if !x.Deleted() {
			mark(x.GroupID, GroupRedis)
		}
	}
	for _, x := range d.S3Conns {
		if !x.Deleted() {
			mark(x.GroupID, GroupS3)
		}
	}
	only := func(gid string, k GroupKind) bool { u := uses[gid]; return len(u) == 1 && u[k] }

	changed := false
	type key struct {
		id string
		k  GroupKind
	}
	memo := map[key]string{}
	// of returns the id of the group of kind k that stands for gid ("" when gid is no live group)
	var of func(gid string, k GroupKind, depth int) string
	of = func(gid string, k GroupKind, depth int) string {
		i, ok := idx[gid]
		if !ok || depth > 64 {
			return ""
		}
		if d.Groups[i].Kind == k {
			return gid
		}
		if id, ok := memo[key{gid, k}]; ok {
			return id
		}
		parent := d.Groups[i].ParentID
		if only(gid, k) && d.Groups[i].Kind == GroupHosts {
			// used by this kind alone: the group itself moves
			memo[key{gid, k}] = gid
			d.Groups[i].Kind = k
			d.Groups[i].ParentID = of(parent, k, depth+1)
			d.Groups[i].UpdatedAt = now
			changed = true
			return gid
		}
		cp := d.Groups[i]
		cp.Meta = Meta{ID: NewID(), UpdatedAt: now}
		cp.Kind = k
		memo[key{gid, k}] = cp.ID
		cp.ParentID = of(parent, k, depth+1)
		d.Groups = append(d.Groups, cp)
		idx[cp.ID] = len(d.Groups) - 1
		changed = true
		return cp.ID
	}
	move := func(m *Meta, gid *string, k GroupKind) {
		if m.Deleted() || *gid == "" {
			return
		}
		i, ok := idx[*gid]
		if !ok || d.Groups[i].Kind == k {
			return
		}
		if id := of(*gid, k, 0); id != *gid {
			*gid = id
			m.UpdatedAt = now
			changed = true
		}
	}
	for j := range d.Clusters {
		move(&d.Clusters[j].Meta, &d.Clusters[j].GroupID, GroupClusters)
	}
	for j := range d.RedisConns {
		move(&d.RedisConns[j].Meta, &d.RedisConns[j].GroupID, GroupRedis)
	}
	for j := range d.S3Conns {
		move(&d.S3Conns[j].Meta, &d.S3Conns[j].GroupID, GroupS3)
	}
	// a host in a group of another kind (only from a sync with a machine that sorted it differently) leaves the group
	for j := range d.Hosts {
		h := &d.Hosts[j]
		if i, ok := idx[h.GroupID]; ok && !h.Deleted() && d.Groups[i].Kind != GroupHosts {
			h.GroupID, h.UpdatedAt, changed = "", now, true
		}
	}
	// a child group under a parent of another kind: an empty one follows its parent, any other is lifted to the top level
	for again := true; again; {
		again = false
		for j := range d.Groups {
			g := &d.Groups[j]
			if g.Deleted() || g.ParentID == "" {
				continue
			}
			p, ok := idx[g.ParentID]
			if !ok || d.Groups[p].Kind == g.Kind {
				continue
			}
			if len(uses[g.ID]) == 0 {
				g.Kind = d.Groups[p].Kind
			} else {
				g.ParentID = ""
			}
			g.UpdatedAt, changed, again = now, true, true
		}
	}
	return changed
}

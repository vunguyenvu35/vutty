package usecase

import (
	"slices"

	"vutty/internal/domain"
)

// syncWhat is a copy of what the user ticked.
func (c *Core) syncWhat() []string {
	c.setMu.Lock()
	defer c.setMu.Unlock()
	return slices.Clone(c.settings.SyncWhat)
}

// secretsOf keeps the secrets of one side: the kubeconfigs of the clusters, or all the others (keys, passwords, Telnet logins —
// a standalone Redis connection's password included, since it has the same Kind as any other password and travels with Keys
// and passwords, not with its own record). They are ticked apart: a cluster is useless without its kubeconfig, and the
// kubeconfig has no use apart from its cluster.
func secretsOf(secrets []domain.Secret, kubeconfigs bool) []domain.Secret {
	var out []domain.Secret
	for _, s := range secrets {
		if (s.Kind == domain.SecretKubeconfig) == kubeconfigs {
			out = append(out, s)
		}
	}
	return out
}

// groupSync is the sync choice that each kind of group travels with: a page's groups go with its records.
var groupSync = map[domain.GroupKind]string{
	domain.GroupHosts: syncHosts, domain.GroupClusters: syncClusters, domain.GroupRedis: syncRedisConns, domain.GroupS3: syncS3Conns,
}

// groupsTicked keeps the groups whose page is ticked (ticked true) or unticked (false).
func groupsTicked(groups []domain.Group, what []string, ticked bool) []domain.Group {
	var out []domain.Group
	for _, g := range groups {
		if slices.Contains(what, groupSync[g.Kind]) == ticked {
			out = append(out, g)
		}
	}
	return out
}

// selectData is what this machine sends: the kinds of data that are ticked. An unticked kind is left out of the local
// bundle, so the merge keeps what the repository holds for it and nothing is sent.
func selectData(d domain.Data, secrets []domain.Secret, what []string) (domain.Data, []domain.Secret) {
	d.Groups = groupsTicked(d.Groups, what, true)
	if !slices.Contains(what, syncHosts) {
		d.Hosts = nil
	}
	var out []domain.Secret
	if slices.Contains(what, syncKeys) {
		out = append(out, secretsOf(secrets, false)...)
	} else {
		d.Identities = nil
	}
	if slices.Contains(what, syncClusters) {
		out = append(out, secretsOf(secrets, true)...)
	} else {
		d.Clusters = nil
	}
	if !slices.Contains(what, syncRedisConns) {
		d.RedisConns = nil
	}
	if !slices.Contains(what, syncS3Conns) {
		d.S3Conns = nil
	}
	if !slices.Contains(what, syncForwards) {
		d.Forwards = nil
	}
	if !slices.Contains(what, syncSnippets) {
		d.Snippets = nil
	}
	return d, out
}

// keepUnticked is what this machine keeps after a sync: the merged data for the kinds that are ticked, and for an unticked kind
// what it already had (the repository's copy of it is not brought here).
func keepUnticked(merged, own domain.Data, mergedSecrets, ownSecrets []domain.Secret, what []string) (domain.Data, []domain.Secret) {
	merged.Groups = append(groupsTicked(merged.Groups, what, true), groupsTicked(own.Groups, what, false)...)
	if !slices.Contains(what, syncHosts) {
		merged.Hosts = own.Hosts
	}
	keys, clusters := mergedSecrets, mergedSecrets
	if !slices.Contains(what, syncKeys) {
		merged.Identities, keys = own.Identities, ownSecrets
	}
	if !slices.Contains(what, syncClusters) {
		merged.Clusters, clusters = own.Clusters, ownSecrets
	}
	mergedSecrets = append(secretsOf(keys, false), secretsOf(clusters, true)...)
	if !slices.Contains(what, syncRedisConns) {
		merged.RedisConns = own.RedisConns
	}
	if !slices.Contains(what, syncS3Conns) {
		merged.S3Conns = own.S3Conns
	}
	if !slices.Contains(what, syncForwards) {
		merged.Forwards = own.Forwards
	}
	if !slices.Contains(what, syncSnippets) {
		merged.Snippets = own.Snippets
	}
	return merged, mergedSecrets
}

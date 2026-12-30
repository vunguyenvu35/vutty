package usecase

import (
	"sort"

	"vutty/internal/domain"
)

// HostService manages groups and hosts. Deletes are tombstones.
type HostService struct{ c *Core }

func NewHostService(c *Core) *HostService { return &HostService{c} }

func (s *HostService) ListGroups() []domain.Group { return s.c.Store.ListGroups() }

func (s *HostService) SaveGroup(g domain.Group) (domain.Group, error) { return s.c.Store.SaveGroup(g) }

// DeleteGroup removes the group with its hosts and its child groups (with theirs), and forgets the Telnet passwords of those hosts.
func (s *HostService) DeleteGroup(id string) error {
	gone := map[string]bool{id: true}
	groups := s.c.Store.ListGroups()
	for grew := true; grew; {
		grew = false
		for _, g := range groups {
			if !gone[g.ID] && gone[g.ParentID] {
				gone[g.ID] = true
				grew = true
			}
		}
	}
	var hostIDs []string
	for _, h := range s.c.Store.ListHosts(domain.HostFilter{}) {
		if gone[h.GroupID] {
			hostIDs = append(hostIDs, h.ID)
		}
	}
	if err := s.c.Store.DeleteGroup(id); err != nil {
		return err
	}
	if s.c.Vault != nil {
		for _, hid := range hostIDs {
			_ = s.c.Vault.DeleteSecret(domain.TelnetSecretRef(hid)) // nothing to delete is fine
			_ = s.c.Vault.DeleteSecret(domain.FTPSecretRef(hid))
		}
	}
	return nil
}

func (s *HostService) ListHosts(f domain.HostFilter) []domain.Host { return s.c.Store.ListHosts(f) }

func (s *HostService) GetHost(id string) (domain.Host, error) { return s.c.Store.GetHost(id) }

func (s *HostService) SaveHost(h domain.Host) (domain.Host, error) { return s.c.Store.SaveHost(h) }

func (s *HostService) DeleteHost(id string) error {
	if err := s.c.Store.DeleteHost(id); err != nil {
		return err
	}
	if s.c.Vault != nil {
		_ = s.c.Vault.DeleteSecret(domain.TelnetSecretRef(id)) // nothing to delete is fine
		_ = s.c.Vault.DeleteSecret(domain.FTPSecretRef(id))
	}
	return nil
}

// SetTelnetPassword keeps the Telnet password of a host in the vault; an empty password forgets it.
func (s *HostService) SetTelnetPassword(hostID, password string) error {
	if _, err := s.c.Store.GetHost(hostID); err != nil {
		return err
	}
	ref := domain.TelnetSecretRef(hostID)
	if password == "" {
		_ = s.c.Vault.DeleteSecret(ref)
		return nil
	}
	return vaultErr(s.c.Vault.PutSecret(ref, domain.SecretPassword, []byte(password)))
}

// SetFTPPassword keeps the FTP password of a host in the vault; an empty password forgets it.
func (s *HostService) SetFTPPassword(hostID, password string) error {
	if _, err := s.c.Store.GetHost(hostID); err != nil {
		return err
	}
	ref := domain.FTPSecretRef(hostID)
	if password == "" {
		_ = s.c.Vault.DeleteSecret(ref)
		return nil
	}
	return vaultErr(s.c.Vault.PutSecret(ref, domain.SecretPassword, []byte(password)))
}

// EnvUsage is a custom environment and how many records of each kind are in it.
type EnvUsage struct {
	Name     string `json:"name"`
	Hosts    int    `json:"hosts"`
	Clusters int    `json:"clusters"`
	Redis    int    `json:"redis"`
	S3       int    `json:"s3"`
}

// Environments lists the custom environment names in use (dev, staging and prod are left out), sorted by name.
func (s *HostService) Environments() []EnvUsage {
	use := map[domain.Env]*EnvUsage{}
	count := func(e domain.Env, field func(*EnvUsage) *int) {
		if e == "" || domain.BuiltinEnv(e) {
			return
		}
		if use[e] == nil {
			use[e] = &EnvUsage{Name: string(e)}
		}
		*field(use[e])++
	}
	for _, x := range s.c.Store.ListHosts(domain.HostFilter{}) {
		count(x.Env, func(u *EnvUsage) *int { return &u.Hosts })
	}
	for _, x := range s.c.Store.ListClusters() {
		count(x.Env, func(u *EnvUsage) *int { return &u.Clusters })
	}
	for _, x := range s.c.Store.ListRedisConns() {
		count(x.Env, func(u *EnvUsage) *int { return &u.Redis })
	}
	for _, x := range s.c.Store.ListS3Conns() {
		count(x.Env, func(u *EnvUsage) *int { return &u.S3 })
	}
	out := make([]EnvUsage, 0, len(use))
	for _, u := range use {
		out = append(out, *u)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out
}

// RenameEnv moves everything in the custom environment from to the environment to; "" takes the environment off them.
// It returns how many records changed.
func (s *HostService) RenameEnv(from, to string) (int, error) {
	return s.c.Store.RenameEnv(domain.Env(from), domain.Env(to))
}

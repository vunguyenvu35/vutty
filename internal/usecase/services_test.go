package usecase

import (
	"bufio"
	"encoding/json"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"

	"vutty/internal/domain"
	"vutty/internal/testssh"
	"vutty/internal/vault"
)

func echoLn(t *testing.T) int {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ln.Close() })
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go func() {
				defer c.Close()
				l, err := bufio.NewReader(c).ReadString('\n')
				if err == nil {
					c.Write([]byte("echo:" + l))
				}
			}()
		}
	}()
	return ln.Addr().(*net.TCPAddr).Port
}

func ask(t *testing.T, addr string) string {
	t.Helper()
	c, err := net.DialTimeout("tcp", addr, 2*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	c.SetDeadline(time.Now().Add(3 * time.Second))
	c.Write([]byte("hi\n"))
	l, _ := bufio.NewReader(c).ReadString('\n')
	return l
}

// ---- forwards ----

func TestForwardOnDedicatedConnection(t *testing.T) {
	h := newHarness(t).unlocked(t)
	srv := startServer(t)
	host := h.sshHost(t, "bastion", srv, "")
	dest := echoLn(t)
	f, err := h.app.Forward.SaveForward(domain.PortForward{HostID: host.ID, Type: domain.ForwardLocal, BindPort: 0, DestHost: "127.0.0.1", DestPort: dest})
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() { done <- h.app.Forward.Start(f.ID) }()
	h.trust(t, "fwd-"+f.ID)
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	st := h.app.Forward.List()
	if len(st) != 1 || st[0].State != "running" || st[0].Addr == "" {
		t.Fatalf("%+v", st)
	}
	if got := ask(t, st[0].Addr); got != "echo:hi\n" {
		t.Fatalf("got %q", got)
	}
	if err := h.app.Forward.Start(f.ID); err == nil {
		t.Fatal("double start accepted")
	}
	if err := h.app.Forward.Stop(f.ID); err != nil {
		t.Fatal(err)
	}
	if h.app.Forward.List()[0].State != "stopped" {
		t.Fatal("not stopped")
	}
	if _, err := net.DialTimeout("tcp", st[0].Addr, 300*time.Millisecond); err == nil {
		t.Fatal("port still open after stop")
	}
	if err := h.app.Forward.Stop(f.ID); err == nil {
		t.Fatal("stopping a stopped forward should report an error")
	}
	if h.rec.count("forward:state") < 2 {
		t.Fatal("forward:state events missing")
	}
}

func TestForwardAutoStartRidesSessionAndDiesWithIt(t *testing.T) {
	h := newHarness(t).unlocked(t)
	srv := startServer(t)
	host := h.sshHost(t, "bastion", srv, "")
	dest := echoLn(t)
	f, _ := h.app.Forward.SaveForward(domain.PortForward{HostID: host.ID, Type: domain.ForwardLocal, DestHost: "127.0.0.1", DestPort: dest, AutoStart: true})

	sid, _ := h.open(host.ID, 80, 24)
	h.trust(t, sid)
	h.rec.wait(t, "term:ready:"+sid)
	var addr string
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		if l := h.app.Forward.List(); len(l) == 1 && l[0].State == "running" {
			addr = l[0].Addr
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if addr == "" {
		t.Fatal("auto_start forward did not come up")
	}
	if got := ask(t, addr); got != "echo:hi\n" {
		t.Fatalf("got %q", got)
	}
	if srv.Logins() != 1 {
		t.Fatalf("forward opened its own connection: logins=%d", srv.Logins())
	}
	// manual Start while it is running on the session is refused
	if err := h.app.Forward.Start(f.ID); err == nil {
		t.Fatal("start of a running forward accepted")
	}
	h.app.Session.Close(sid)
	if l := h.app.Forward.List()[0]; l.State != "stopped" {
		t.Fatalf("forward outlived its session: %+v", l)
	}
	if _, err := net.DialTimeout("tcp", addr, 300*time.Millisecond); err == nil {
		t.Fatal("port still open after session close")
	}
}

func TestAutoStartForwardIsRebuiltAfterReconnect(t *testing.T) {
	h := newHarness(t).unlocked(t)
	srv := startServer(t)
	host := h.sshHost(t, "bastion", srv, "")
	dest := echoLn(t)
	h.app.Forward.SaveForward(domain.PortForward{HostID: host.ID, Type: domain.ForwardLocal, DestHost: "127.0.0.1", DestPort: dest, AutoStart: true})
	sid, _ := h.open(host.ID, 80, 24)
	h.trust(t, sid)
	h.rec.waitCount(t, "term:ready:"+sid, 1)
	srv.DropConnections()
	h.rec.wait(t, "term:closed:"+sid)
	// poll until the forward is reported stopped (session teardown)
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) && h.app.Forward.List()[0].State == "running" {
		time.Sleep(10 * time.Millisecond)
	}
	if h.app.Forward.List()[0].State == "running" {
		t.Fatal("forward still running after link loss")
	}
	if err := h.app.Session.Reconnect(sid, 80, 24); err != nil {
		t.Fatal(err)
	}
	h.rec.waitCount(t, "term:ready:"+sid, 2)
	l := h.app.Forward.List()[0]
	if l.State != "running" {
		t.Fatalf("auto_start forward not rebuilt: %+v", l)
	}
	if got := ask(t, l.Addr); got != "echo:hi\n" {
		t.Fatalf("got %q", got)
	}
}

func TestDeleteForwardStopsIt(t *testing.T) {
	h := newHarness(t).unlocked(t)
	srv := startServer(t)
	host := h.sshHost(t, "b", srv, "")
	f, _ := h.app.Forward.SaveForward(domain.PortForward{HostID: host.ID, Type: domain.ForwardDynamic})
	go h.app.Forward.Start(f.ID)
	h.trust(t, "fwd-"+f.ID)
	h.rec.waitCount(t, "forward:state", 1)
	if err := h.app.Forward.DeleteForward(f.ID); err != nil {
		t.Fatal(err)
	}
	if len(h.app.Forward.List()) != 0 {
		t.Fatal("forward still listed")
	}
}

func TestForwardErrorStateIsReported(t *testing.T) {
	h := newHarness(t).unlocked(t)
	srv := startServer(t)
	host := h.sshHost(t, "b", srv, "")
	busy, _ := net.Listen("tcp", "127.0.0.1:0")
	defer busy.Close()
	f, _ := h.app.Forward.SaveForward(domain.PortForward{HostID: host.ID, Type: domain.ForwardDynamic, BindPort: busy.Addr().(*net.TCPAddr).Port})
	done := make(chan error, 1)
	go func() { done <- h.app.Forward.Start(f.ID) }()
	h.trust(t, "fwd-"+f.ID)
	if err := <-done; err == nil {
		t.Fatal("expected bind error")
	}
	if l := h.app.Forward.List()[0]; l.State != "error" || l.Error == "" {
		t.Fatalf("%+v", l)
	}
}

// ---- vault service ----

func TestVaultServiceLifecycleAndLockEvent(t *testing.T) {
	h := newHarness(t)
	v := h.app.Vault
	if st := v.Status(); st.Exists || st.Unlocked {
		t.Fatalf("%+v", st)
	}
	if err := v.Create("short"); err == nil {
		t.Fatal("weak password accepted")
	}
	if err := v.Create(masterPW); err != nil {
		t.Fatal(err)
	}
	v.Lock()
	h.rec.wait(t, "vault:locked")
	if err := v.Unlock("wrong wrong wrong"); err == nil {
		t.Fatal("wrong password accepted")
	}
	if err := v.Unlock(masterPW); err != nil {
		t.Fatal(err)
	}
	if err := v.ChangePassword(masterPW, "a brand new password"); err != nil {
		t.Fatal(err)
	}
	if err := v.SetAutoLock(-1); err == nil {
		t.Fatal("negative auto-lock accepted")
	}
	if err := v.SetAutoLock(5); err != nil || v.Status().AutoLockMinutes != 5 {
		t.Fatalf("%v %+v", err, v.Status())
	}
	if err := v.EnableBiometric(); err != nil {
		t.Fatal(err)
	}
	v.Lock()
	if err := v.UnlockBiometric(); err != nil {
		t.Fatal(err)
	}
	// auto-lock setting persists across restart
	core2, err := testCore(t, h.core.Dir, nil)
	if err != nil {
		t.Fatal(err)
	}
	if core2.settings.AutoLockMinutes != 5 {
		t.Fatalf("settings not persisted: %+v", core2.settings)
	}
}

func TestIdentitiesNeverExposeSecrets(t *testing.T) {
	h := newHarness(t).unlocked(t)
	v := h.app.Vault
	pw, err := v.AddPassword("db", "dba", "SUPER-SECRET-PW")
	if err != nil {
		t.Fatal(err)
	}
	gen, err := v.GenerateKey("deploy", "ed25519")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(gen.PublicKey, "ssh-ed25519 ") {
		t.Fatalf("public key: %q", gen.PublicKey)
	}
	pub, err := v.PublicKey(gen.ID)
	if err != nil || pub != gen.PublicKey {
		t.Fatalf("%q %v", pub, err)
	}
	if _, err := v.PublicKey(pw.ID); err == nil {
		t.Fatal("password identity has no public key")
	}
	if _, err := v.GenerateKey("rsa", "rsa"); err == nil {
		t.Fatal("unsupported type accepted")
	}
	for _, id := range v.ListIdentities() {
		blob := id.Name + id.Username + id.PublicKey + id.SecretRef
		if strings.Contains(blob, "SUPER-SECRET-PW") || strings.Contains(blob, "PRIVATE KEY") {
			t.Fatalf("identity leaks secret: %+v", id)
		}
	}
	// the secret ref is an opaque vault id; hosts that use it block deletion
	host, _ := h.app.Host.SaveHost(domain.Host{Hostname: "x", IdentityID: pw.ID})
	if err := v.DeleteIdentity(pw.ID); err == nil {
		t.Fatal("deleted identity in use")
	}
	h.app.Host.DeleteHost(host.ID)
	if err := v.DeleteIdentity(pw.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := h.core.Vault.GetSecret(pw.SecretRef); err == nil {
		t.Fatal("secret survived identity deletion")
	}
}

func TestLockedVaultRefusesSecretOperations(t *testing.T) {
	h := newHarness(t).unlocked(t)
	h.app.Vault.Lock()
	if _, err := h.app.Vault.AddPassword("x", "u", "p"); err == nil {
		t.Fatal("AddPassword on locked vault")
	}
	if _, err := h.app.Vault.GenerateKey("x", ""); err == nil {
		t.Fatal("GenerateKey on locked vault")
	}
	if _, err := h.app.Vault.AddKeyPEM("x", "pem", ""); err == nil {
		t.Fatal("AddKeyPEM on locked vault")
	}
}

func TestAddKeyFromFileWithPassphrase(t *testing.T) {
	h := newHarness(t).unlocked(t)
	// encrypted key
	raw, _ := mustEd25519()
	blk, err := ssh.MarshalPrivateKeyWithPassphrase(raw, "k", []byte("pass phrase"))
	if err != nil {
		t.Fatal(err)
	}
	p := filepath.Join(t.TempDir(), "id")
	os.WriteFile(p, pemEncode(blk), 0o600)

	if _, err := h.app.Vault.AddKey("enc", p, ""); err == nil || !strings.Contains(err.Error(), "passphrase") {
		t.Fatalf("expected passphrase error, got %v", err)
	}
	if _, err := h.app.Vault.AddKey("enc", p, "wrong"); err == nil {
		t.Fatal("wrong passphrase accepted")
	}
	id, err := h.app.Vault.AddKey("enc", p, "pass phrase")
	if err != nil {
		t.Fatal(err)
	}
	// stored decrypted: usable without a passphrase later
	pemStored, _ := h.core.Vault.GetSecret(id.SecretRef)
	if _, err := vault.ParsePrivateKey(pemStored, nil); err != nil {
		t.Fatalf("stored key unusable: %v", err)
	}
	if _, err := h.app.Vault.AddKey("missing", filepath.Join(t.TempDir(), "nope"), ""); err == nil {
		t.Fatal("missing file accepted")
	}
}

func TestSessionWithGeneratedKeyIdentity(t *testing.T) {
	h := newHarness(t).unlocked(t)
	id, _ := h.app.Vault.GenerateKey("k", "ed25519")
	pk, _, _, _, _ := ssh.ParseAuthorizedKey([]byte(id.PublicKey))
	srv, _ := startKeyServer(t, pk)
	host, _ := h.app.Host.SaveHost(modelHost("keyed", srv.Port(), id.ID))
	sid, _ := h.open(host.ID, 80, 24)
	h.trust(t, sid)
	h.rec.waitOutput(t, sid, "READY")
}

// ---- import / export ----

func TestImportSSHConfigWithKeysAndConflicts(t *testing.T) {
	h := newHarness(t).unlocked(t)
	dir := t.TempDir()
	priv, _, _ := vault.GenerateEd25519("t")
	keyPath := filepath.Join(dir, "id_ed25519")
	os.WriteFile(keyPath, priv, 0o600)
	os.MkdirAll(filepath.Join(dir, "config.d"), 0o700)
	os.WriteFile(filepath.Join(dir, "config"), []byte("Include config.d/*\n"), 0o600)
	os.WriteFile(filepath.Join(dir, "config.d", "acme-prod"), []byte(
		"Host bastion\n  HostName b.example.com\n  User ops\n  IdentityFile "+keyPath+"\n"+
			"Host db\n  HostName 10.0.0.5\n  User dba\n  ProxyJump bastion\n  IdentityFile "+keyPath+"\n  LocalForward 3306 127.0.0.1:3306\n"), 0o600)

	rep, err := h.app.ImportExp.ImportSSHConfig(filepath.Join(dir, "config"), "skip")
	if err != nil {
		t.Fatal(err)
	}
	if rep.HostsAdded != 2 || rep.GroupsAdded != 1 || rep.ForwardsAdded != 1 || rep.KeysImported != 1 {
		t.Fatalf("%+v", rep)
	}
	hosts := h.app.Host.ListHosts(domain.HostFilter{})
	if len(hosts) != 2 {
		t.Fatalf("%+v", hosts)
	}
	for _, x := range hosts {
		if x.IdentityID == "" || x.GroupID == "" {
			t.Fatalf("host missing identity/group: %+v", x)
		}
	}
	if len(h.app.Vault.ListIdentities()) != 1 {
		t.Fatal("the shared key file should map to one identity")
	}
	// second import with skip: nothing new
	rep2, _ := h.app.ImportExp.ImportSSHConfig(filepath.Join(dir, "config"), "skip")
	if rep2.HostsAdded != 0 || len(rep2.Skipped) != 2 {
		t.Fatalf("%+v", rep2)
	}
	rep3, _ := h.app.ImportExp.ImportSSHConfig(filepath.Join(dir, "config"), "duplicate")
	if rep3.HostsAdded != 2 || len(h.app.Host.ListHosts(domain.HostFilter{})) != 4 {
		t.Fatalf("%+v", rep3)
	}
	if _, err := h.app.ImportExp.ImportSSHConfig(filepath.Join(dir, "config"), "bogus"); err == nil {
		t.Fatal("bad policy accepted")
	}
	if _, err := h.app.ImportExp.ImportSSHConfig(filepath.Join(dir, "none"), "skip"); err == nil {
		t.Fatal("missing file accepted")
	}
}

func TestImportWithLockedVaultStillImportsHosts(t *testing.T) {
	h := newHarness(t).unlocked(t)
	h.app.Vault.Lock()
	dir := t.TempDir()
	priv, _, _ := vault.GenerateEd25519("t")
	os.WriteFile(filepath.Join(dir, "k"), priv, 0o600)
	os.WriteFile(filepath.Join(dir, "config"), []byte("Host a\n  HostName a\n  IdentityFile "+filepath.Join(dir, "k")+"\n"), 0o600)
	rep, err := h.app.ImportExp.ImportSSHConfig(filepath.Join(dir, "config"), "skip")
	if err != nil {
		t.Fatal(err)
	}
	if rep.HostsAdded != 1 || rep.KeysImported != 0 || !strings.Contains(strings.Join(rep.Warnings, "|"), "locked") {
		t.Fatalf("%+v", rep)
	}
}

func TestExportSSHConfigKeysOptIn(t *testing.T) {
	h := newHarness(t).unlocked(t)
	id, _ := h.app.Vault.GenerateKey("k", "ed25519")
	h.app.Host.SaveHost(domain.Host{Label: "a", Hostname: "a", IdentityID: id.ID, Username: "u"})

	out := t.TempDir()
	rep, err := h.app.ImportExp.ExportSSHConfig(out, false)
	if err != nil || len(rep.KeyFiles) != 0 {
		t.Fatalf("%v %+v", err, rep)
	}
	rep, err = h.app.ImportExp.ExportSSHConfig(t.TempDir(), true)
	if err != nil || len(rep.KeyFiles) != 1 {
		t.Fatalf("%v %+v", err, rep)
	}
	body, _ := os.ReadFile(rep.KeyFiles[0])
	if _, err := vault.ParsePrivateKey(body, nil); err != nil {
		t.Fatalf("exported key invalid: %v", err)
	}
	h.app.Vault.Lock()
	if _, err := h.app.ImportExp.ExportSSHConfig(t.TempDir(), true); err == nil {
		t.Fatal("key export with locked vault")
	}
	if _, err := h.app.ImportExp.ExportSSHConfig("", false); err == nil {
		t.Fatal("empty dir accepted")
	}
}

func TestBackupExportImportIntoFreshInstall(t *testing.T) {
	a := newHarness(t).unlocked(t)
	srv := startServer(t)
	host := a.sshHost(t, "web", srv, "")
	backup := filepath.Join(t.TempDir(), "backup.vubak")
	if err := a.app.ImportExp.ExportBackup(backup, "short"); err == nil {
		t.Fatal("short backup password accepted")
	}
	if err := a.app.ImportExp.ExportBackup(backup, "backup-password"); err != nil {
		t.Fatal(err)
	}
	raw, _ := os.ReadFile(backup)
	if strings.Contains(string(raw), "127.0.0.1") {
		t.Fatal("backup not encrypted")
	}

	b := newHarness(t).unlocked(t) // different vault & master password key
	if err := b.app.ImportExp.ImportBackup(backup, "wrong-password"); err == nil {
		t.Fatal("wrong backup password accepted")
	}
	if err := b.app.ImportExp.ImportBackup(backup, "backup-password"); err != nil {
		t.Fatal(err)
	}
	got, err := b.app.Host.GetHost(host.ID)
	if err != nil || got.Label != "web" {
		t.Fatalf("%v %+v", err, got)
	}
	// restored identity works for a real connection
	sid, _ := b.open(host.ID, 80, 24)
	b.trust(t, sid)
	b.rec.waitOutput(t, sid, "READY")

	b.app.Vault.Lock()
	if err := b.app.ImportExp.ImportBackup(backup, "backup-password"); err == nil {
		t.Fatal("import into locked vault")
	}
}

func TestExportPlainJSONHasNoSecrets(t *testing.T) {
	h := newHarness(t).unlocked(t)
	id, _ := h.app.Vault.AddPassword("p", "u", "TOPSECRET")
	h.app.Host.SaveHost(domain.Host{Label: "a", Hostname: "a.example", IdentityID: id.ID})
	p := filepath.Join(t.TempDir(), "hosts.json")
	if err := h.app.ImportExp.ExportPlainJSON(p); err != nil {
		t.Fatal(err)
	}
	b, _ := os.ReadFile(p)
	if strings.Contains(string(b), "TOPSECRET") || strings.Contains(string(b), id.SecretRef) {
		t.Fatalf("secret material in plain export:\n%s", b)
	}
	if !strings.Contains(string(b), "a.example") {
		t.Fatal("hosts missing")
	}
}

// ---- sync ----

func bareRepo(t *testing.T) string {
	t.Helper()
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git missing")
	}
	d := filepath.Join(t.TempDir(), "r.git")
	if out, err := exec.Command("git", "init", "-q", "--bare", "-b", "main", d).CombinedOutput(); err != nil {
		t.Fatalf("%v %s", err, out)
	}
	return d
}

func TestSyncTwoMachinesEndToEnd(t *testing.T) {
	remote := bareRepo(t)
	a := newHarness(t).unlocked(t)
	srv := startServer(t)
	host := a.sshHost(t, "shared-host", srv, "")

	if st := a.app.Sync.Status(); st.Configured {
		t.Fatal("sync should start unconfigured")
	}
	if err := a.app.Sync.SyncNow(); err == nil {
		t.Fatal("sync without configuration accepted")
	}
	if err := a.app.Sync.Configure(remote); err != nil {
		t.Fatal(err)
	}
	if err := a.app.Sync.SyncNow(); err != nil {
		t.Fatal(err)
	}
	if st := a.app.Sync.Status(); !st.Configured || st.LastSync.IsZero() || st.LastError != "" {
		t.Fatalf("%+v", st)
	}

	// brand new machine: join with the master password
	b := newHarness(t)
	if err := b.app.Sync.Configure(remote); err != nil {
		t.Fatal(err)
	}
	if err := b.app.Sync.JoinExisting("wrong password here"); err == nil {
		t.Fatal("wrong password joined")
	}
	if err := b.app.Sync.JoinExisting(masterPW); err != nil {
		t.Fatal(err)
	}
	if got, err := b.app.Host.GetHost(host.ID); err != nil || got.Label != "shared-host" {
		t.Fatalf("%v %+v", err, got)
	}
	sid, _ := b.open(host.ID, 80, 24)
	b.trust(t, sid)
	b.rec.waitOutput(t, sid, "READY") // secret travelled and decrypts on machine B

	// edits on B reach A; delete on A reaches B
	nh, _ := b.app.Host.SaveHost(domain.Host{Label: "from-b", Hostname: "b.example"})
	if err := b.app.Sync.SyncNow(); err != nil {
		t.Fatal(err)
	}
	a.app.Host.DeleteHost(host.ID)
	if err := a.app.Sync.SyncNow(); err != nil {
		t.Fatal(err)
	}
	if _, err := a.app.Host.GetHost(nh.ID); err != nil {
		t.Fatalf("A did not receive B's host: %v", err)
	}
	if err := b.app.Sync.SyncNow(); err != nil {
		t.Fatal(err)
	}
	if _, err := b.app.Host.GetHost(host.ID); err == nil {
		t.Fatal("deletion did not reach B")
	}
	if err := b.app.Sync.JoinExisting(masterPW); err == nil {
		t.Fatal("join on a machine that already has a vault")
	}
}

// A machine that already has its own vault can join the vault a repository belongs to: it takes that vault's
// key and master password, keeps its own hosts and saved passwords, and a copy of what it had is saved first.
func TestJoinRemoteVaultKeepsLocalHostsAndSecrets(t *testing.T) {
	remote := bareRepo(t)
	a := newHarness(t).unlocked(t)
	aHost, err := a.app.Host.SaveHost(domain.Host{Label: "from-a", Hostname: "a.example"})
	if err != nil {
		t.Fatal(err)
	}
	if err := a.app.Sync.Configure(remote); err != nil {
		t.Fatal(err)
	}
	if err := a.app.Sync.SyncNow(); err != nil {
		t.Fatal(err)
	}

	// B has a vault of its own, with a host that has a saved password
	const bPW = "another master password 42"
	b := newHarness(t)
	if err := b.app.Vault.Create(bPW); err != nil {
		t.Fatal(err)
	}
	srv := startServer(t)
	bHost := b.sshHost(t, "from-b", srv, "")
	if err := b.app.Sync.Configure(remote); err != nil {
		t.Fatal(err)
	}
	if err := b.app.Sync.SyncNow(); err == nil || !strings.Contains(err.Error(), "different vault key") {
		t.Fatalf("a plain sync must stop on different keys: %v", err)
	}

	// a wrong password changes nothing
	if err := b.app.Sync.JoinRemoteVault("not the password at all"); err == nil {
		t.Fatal("joined with a wrong password")
	}
	b.app.Vault.Lock()
	if err := b.app.Vault.Unlock(bPW); err != nil {
		t.Fatalf("after a refused join the old password must still work: %v", err)
	}

	if err := b.app.Sync.JoinRemoteVault(masterPW); err != nil {
		t.Fatal(err)
	}
	if _, err := b.app.Host.GetHost(aHost.ID); err != nil {
		t.Fatalf("B did not receive A's host: %v", err)
	}
	if got, err := b.app.Host.GetHost(bHost.ID); err != nil || got.Label != "from-b" {
		t.Fatalf("B lost its own host: %v %+v", err, got)
	}
	sid, _ := b.open(bHost.ID, 80, 24)
	b.trust(t, sid)
	b.rec.waitOutput(t, sid, "READY") // B's saved password was sealed again and still decrypts

	// the master password is now the synced vault's
	b.app.Vault.Lock()
	if err := b.app.Vault.Unlock(bPW); err == nil {
		t.Fatal("the old password still opens the vault")
	}
	if err := b.app.Vault.Unlock(masterPW); err != nil {
		t.Fatal(err)
	}
	// a copy of what B had was saved before the change
	matches, _ := filepath.Glob(filepath.Join(b.core.Dir, "backups", "before-joining-*", "vault-before-joining.json"))
	if len(matches) != 1 {
		t.Fatalf("no backup of the vault before joining: %v", matches)
	}

	// and from now on both machines simply sync
	if err := a.app.Sync.SyncNow(); err != nil {
		t.Fatal(err)
	}
	if _, err := a.app.Host.GetHost(bHost.ID); err != nil {
		t.Fatalf("A did not receive B's host: %v", err)
	}
	if err := b.app.Sync.SyncNow(); err != nil {
		t.Fatal(err)
	}
}

// A repository that nobody can open any more is replaced with this vault's data; what was there is kept in backups.
func TestReplaceRemoteOverwritesAnUnreadableRepositoryAndKeepsACopy(t *testing.T) {
	remote := bareRepo(t)
	a := newHarness(t).unlocked(t)
	a.app.Host.SaveHost(domain.Host{Label: "old-data", Hostname: "old.example"})
	a.app.Sync.Configure(remote)
	if err := a.app.Sync.SyncNow(); err != nil {
		t.Fatal(err)
	}

	b := newHarness(t)
	if err := b.app.Vault.Create("another master password 42"); err != nil {
		t.Fatal(err)
	}
	mine, _ := b.app.Host.SaveHost(domain.Host{Label: "mine", Hostname: "mine.example"})
	b.app.Sync.Configure(remote)
	if err := b.app.Sync.SyncNow(); err == nil || !strings.Contains(err.Error(), "different vault key") {
		t.Fatalf("expected a key mismatch: %v", err)
	}
	if err := b.app.Sync.ReplaceRemote(); err != nil {
		t.Fatal(err)
	}
	if matches, _ := filepath.Glob(filepath.Join(b.core.Dir, "backups", "replaced-remote-*", "bundle.enc")); len(matches) != 1 {
		t.Fatalf("the files that were replaced must be kept: %v", matches)
	}
	if err := b.app.Sync.SyncNow(); err != nil {
		t.Fatalf("after replacing, B syncs normally: %v", err)
	}

	// a third machine restores from it with B's password and gets B's data, not the old one
	c := newHarness(t)
	c.app.Sync.Configure(remote)
	if err := c.app.Sync.JoinExisting("another master password 42"); err != nil {
		t.Fatal(err)
	}
	if _, err := c.app.Host.GetHost(mine.ID); err != nil {
		t.Fatalf("C did not get B's host: %v", err)
	}

	// it refuses when this vault can read the repository
	if err := b.app.Sync.ReplaceRemote(); err == nil || !strings.Contains(err.Error(), "can read the repository") {
		t.Fatalf("a readable repository must not be replaced: %v", err)
	}
}

func TestJoinRemoteVaultNeedsAnUnlockedVaultAndABundle(t *testing.T) {
	remote := bareRepo(t)
	h := newHarness(t).unlocked(t)
	h.app.Sync.Configure(remote)
	if err := h.app.Sync.JoinRemoteVault(masterPW); err == nil || !strings.Contains(err.Error(), "nothing to join") {
		t.Fatalf("an empty repository: %v", err)
	}
	h.app.Vault.Lock()
	if err := h.app.Sync.JoinRemoteVault(masterPW); err == nil {
		t.Fatal("joined with a locked vault")
	}
}

func TestSyncRequiresUnlockedVaultAndRepoWithBundle(t *testing.T) {
	remote := bareRepo(t)
	h := newHarness(t).unlocked(t)
	h.app.Sync.Configure(remote)
	h.app.Vault.Lock()
	if err := h.app.Sync.SyncNow(); err == nil {
		t.Fatal("sync with locked vault")
	}
	if st := h.app.Sync.Status(); st.LastError == "" {
		t.Fatal("error not recorded in status")
	}
	empty := newHarness(t)
	empty.app.Sync.Configure(remote)
	if err := empty.app.Sync.JoinExisting(masterPW); err == nil {
		t.Fatal("join of an empty repo")
	}
	if err := h.app.Sync.Configure(""); err == nil {
		t.Fatal("empty URL accepted")
	}
}

// ---- settings ----

func goodSettings() Settings {
	return Settings{Theme: "dark", TerminalTheme: "auto", FontSize: 14, FontFamily: "Menlo, monospace", CursorStyle: "block", CursorBlink: true, Scrollback: 10000, Zoom: 100, ConfirmTabClose: true, RightClick: "paste", CopyOnSelect: true, Shortcuts: map[string]string{}}
}

func TestSettingsValidationAndPersistence(t *testing.T) {
	h := newHarness(t)
	s := h.app.Settings
	d := s.Get()
	if d.Theme != "dark" || d.TerminalTheme != "auto" || d.FontSize != 13 || d.CursorStyle != "block" || !d.CursorBlink || d.Scrollback != 10000 {
		t.Fatalf("defaults: %+v", d)
	}
	bad := map[string]func(*Settings){
		"theme":          func(x *Settings) { x.Theme = "neon" },
		"terminal theme": func(x *Settings) { x.TerminalTheme = "Not A Theme!" },
		"empty terminal": func(x *Settings) { x.TerminalTheme = "" },
		"font small":     func(x *Settings) { x.FontSize = 2 },
		"font big":       func(x *Settings) { x.FontSize = 99 },
		"cursor":         func(x *Settings) { x.CursorStyle = "heart" },
		"scrollback low": func(x *Settings) { x.Scrollback = 10 },
		"scrollback big": func(x *Settings) { x.Scrollback = 10_000_000 },
		"font injection": func(x *Settings) { x.FontFamily = "x; } body { display:none" },
	}
	for name, mutate := range bad {
		in := goodSettings()
		mutate(&in)
		if _, err := s.Save(in); err == nil {
			t.Errorf("%s accepted", name)
		}
	}
	if s.Get().FontSize != 13 {
		t.Fatal("a rejected save changed the settings")
	}
	for _, mode := range []string{"auto", "light", "dark"} {
		in := goodSettings()
		in.Theme, in.TerminalTheme, in.CursorStyle, in.Scrollback = mode, "tokyo-night", "bar", 2500
		if _, err := s.Save(in); err != nil {
			t.Fatalf("%s: %v", mode, err)
		}
	}
	c2, err := testCore(t, h.core.Dir, nil)
	if err != nil {
		t.Fatal(err)
	}
	if g := c2.settings; g.Theme != "dark" || g.TerminalTheme != "tokyo-night" || g.CursorStyle != "bar" || g.Scrollback != 2500 {
		t.Fatalf("not persisted: %+v", g)
	}
}

func TestOldSettingsFileGetsDefaultsForNewFields(t *testing.T) {
	dir := t.TempDir()
	os.MkdirAll(filepath.Join(dir, "data"), 0o700)
	os.WriteFile(filepath.Join(dir, "data", "settings.json"), []byte(`{"theme":"light","font_size":15,"font_family":"Menlo","auto_lock_minutes":5,"sync_url":""}`), 0o600)
	c, err := testCore(t, dir, nil)
	if err != nil {
		t.Fatal(err)
	}
	g := c.settings
	if g.Theme != "light" || g.FontSize != 15 || g.AutoLockMinutes != 5 {
		t.Fatalf("existing values lost: %+v", g)
	}
	if g.TerminalTheme != "auto" || g.CursorStyle != "block" || g.Scrollback != 10000 || !g.CursorBlink {
		t.Fatalf("new fields missing defaults: %+v", g)
	}
}

// Regression: Go nil slices marshal to JSON null, which crashed the UI (".length of null").
func TestReportsNeverMarshalNullSlices(t *testing.T) {
	h := newHarness(t).unlocked(t)
	dir := t.TempDir()
	os.WriteFile(filepath.Join(dir, "config"), []byte("Host a\n  HostName a\n"), 0o600)
	rep, err := h.app.ImportExp.ImportSSHConfig(filepath.Join(dir, "config"), "skip")
	if err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(rep)
	if strings.Contains(string(b), "null") {
		t.Fatalf("import report contains null: %s", b)
	}
	er, err := h.app.ImportExp.ExportSSHConfig(t.TempDir(), false)
	if err != nil {
		t.Fatal(err)
	}
	b, _ = json.Marshal(er)
	if strings.Contains(string(b), "null") {
		t.Fatalf("export report contains null: %s", b)
	}
	// list endpoints too
	for name, v := range map[string]any{"groups": h.app.Host.ListGroups(), "hosts": h.app.Host.ListHosts(domain.HostFilter{Query: "nomatch"}),
		"identities": h.app.Vault.ListIdentities(), "forwards": h.app.Forward.List()} {
		b, _ := json.Marshal(v)
		if string(b) == "null" {
			t.Errorf("%s marshals to null", name)
		}
	}
}

// ---- snippets ----

func TestSnippetServiceLifecycleAndValidation(t *testing.T) {
	h := newHarness(t).unlocked(t)
	sn := h.app.Snippet
	if got := sn.List(); got == nil || len(got) != 0 {
		t.Fatalf("empty list must be a non-nil slice (JSON []): %#v", got)
	}
	if _, err := sn.Save(domain.Snippet{Label: "x"}); err == nil {
		t.Fatal("snippet without a script accepted")
	}
	a, err := sn.Save(domain.Snippet{Label: "Disk usage", Script: "df -h\n", Description: "free space"})
	if err != nil || a.ID == "" {
		t.Fatalf("%v %+v", err, a)
	}
	a.Script = "df -h /\n"
	b, _ := sn.Save(a)
	if b.ID != a.ID || len(sn.List()) != 1 || sn.List()[0].Script != "df -h /\n" {
		t.Fatalf("update broke: %+v", sn.List())
	}
	raw, _ := json.Marshal(sn.List())
	if !strings.Contains(string(raw), `"script":"df -h /\n"`) {
		t.Fatalf("json shape: %s", raw)
	}
	if err := sn.Delete(a.ID); err != nil || len(sn.List()) != 0 {
		t.Fatalf("%v %+v", err, sn.List())
	}
	if err := sn.Delete(a.ID); err == nil {
		t.Fatal("double delete accepted")
	}
}

func TestSnippetsSurviveRestartBackupSyncAndPlainExport(t *testing.T) {
	remote := bareRepo(t)
	a := newHarness(t).unlocked(t)
	snip, _ := a.app.Snippet.Save(domain.Snippet{Label: "Docker clean", Script: "docker system prune -af\n"})

	// restart: new Core on the same directory (SQLite)
	c2, err := testCore(t, a.core.Dir, nil)
	if err != nil {
		t.Fatal(err)
	}
	if got := New(c2).Snippet.List(); len(got) != 1 || got[0].ID != snip.ID {
		t.Fatalf("lost across restart: %+v", got)
	}

	// plain JSON export carries snippets (they are not secrets)
	p := filepath.Join(t.TempDir(), "hosts.json")
	if err := a.app.ImportExp.ExportPlainJSON(p); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(p); !strings.Contains(string(b), "Docker clean") {
		t.Fatalf("plain export lacks snippets:\n%s", b)
	}

	// encrypted backup restore into a fresh install
	bk := filepath.Join(t.TempDir(), "b.vubak")
	if err := a.app.ImportExp.ExportBackup(bk, "backup-password"); err != nil {
		t.Fatal(err)
	}
	b := newHarness(t).unlocked(t)
	if err := b.app.ImportExp.ImportBackup(bk, "backup-password"); err != nil {
		t.Fatal(err)
	}
	if got := b.app.Snippet.List(); len(got) != 1 || got[0].Label != "Docker clean" {
		t.Fatalf("backup restore lost snippets: %+v", got)
	}

	// git sync to a second machine, then a delete propagates back
	if err := a.app.Sync.Configure(remote); err != nil {
		t.Fatal(err)
	}
	if err := a.app.Sync.SyncNow(); err != nil {
		t.Fatal(err)
	}
	m := newHarness(t)
	if err := m.app.Sync.Configure(remote); err != nil {
		t.Fatal(err)
	}
	if err := m.app.Sync.JoinExisting(masterPW); err != nil {
		t.Fatal(err)
	}
	if got := m.app.Snippet.List(); len(got) != 1 || got[0].Script != "docker system prune -af\n" {
		t.Fatalf("sync lost snippets: %+v", got)
	}
	if err := m.app.Snippet.Delete(snip.ID); err != nil {
		t.Fatal(err)
	}
	if err := m.app.Sync.SyncNow(); err != nil {
		t.Fatal(err)
	}
	if err := a.app.Sync.SyncNow(); err != nil {
		t.Fatal(err)
	}
	if got := a.app.Snippet.List(); len(got) != 0 {
		t.Fatalf("delete did not propagate: %+v", got)
	}
}

// ---- reset vault (lost master password) ----

func TestResetVaultErasesSecretsButKeepsHostsAndSnippets(t *testing.T) {
	h := newHarness(t).unlocked(t)
	pw, _ := h.app.Vault.AddPassword("db", "dba", "OLD-SECRET")
	key, _ := h.app.Vault.GenerateKey("deploy", "ed25519")
	agent, _ := h.app.Vault.AddAgent("agent", "me")
	g, _ := h.app.Host.SaveGroup(domain.Group{Name: "prod"})
	host, _ := h.app.Host.SaveHost(domain.Host{Label: "web", Hostname: "w.example", Username: "u", GroupID: g.ID, IdentityID: pw.ID})
	agentHost, _ := h.app.Host.SaveHost(domain.Host{Label: "ag", Hostname: "a.example", Username: "u", IdentityID: agent.ID})
	snip, _ := h.app.Snippet.Save(domain.Snippet{Label: "s", Script: "ls"})
	fwd, _ := h.app.Forward.SaveForward(domain.PortForward{HostID: host.ID, Type: domain.ForwardDynamic})
	if err := h.app.Vault.EnableBiometric(); err != nil {
		t.Fatal(err)
	}
	h.app.Vault.Lock() // the point: it must work while locked

	if err := h.app.Vault.ResetVault("nope"); err == nil {
		t.Fatal("reset without the confirmation text")
	}
	if !h.app.Vault.Status().Exists {
		t.Fatal("a refused reset must not touch the vault")
	}
	if err := h.app.Vault.ResetVault(" RESET "); err != nil {
		t.Fatal(err)
	}

	if st := h.app.Vault.Status(); st.Exists || st.Unlocked || st.KeychainEnabled {
		t.Fatalf("vault still present: %+v", st)
	}
	ids := h.app.Vault.ListIdentities()
	if len(ids) != 1 || ids[0].ID != agent.ID {
		t.Fatalf("only the ssh-agent identity (no secret) should remain: %+v", ids)
	}
	got, err := h.app.Host.GetHost(host.ID)
	if err != nil || got.IdentityID != "" || got.GroupID != g.ID {
		t.Fatalf("host must stay, without the erased identity: %v %+v", err, got)
	}
	if ah, _ := h.app.Host.GetHost(agentHost.ID); ah.IdentityID != agent.ID {
		t.Fatal("host using the agent identity must keep it")
	}
	if len(h.app.Snippet.List()) != 1 || h.app.Snippet.List()[0].ID != snip.ID {
		t.Fatal("snippets lost")
	}
	if len(h.app.Forward.List()) != 1 || h.app.Forward.List()[0].Forward.ID != fwd.ID {
		t.Fatal("forwards lost")
	}
	_ = key

	// a brand-new vault works and cannot read the old secrets
	if err := h.app.Vault.Create("a different master password"); err != nil {
		t.Fatal(err)
	}
	if _, err := h.core.Vault.GetSecret(pw.SecretRef); err == nil {
		t.Fatal("old secret is still readable")
	}
	if _, err := h.app.Vault.AddPassword("new", "u", "NEW-SECRET"); err != nil {
		t.Fatal(err)
	}
	// the old password no longer opens anything
	h.app.Vault.Lock()
	if err := h.app.Vault.Unlock(masterPW); err == nil {
		t.Fatal("the old master password still unlocks")
	}
}

func TestResetVaultLeavesNoOldCiphertextOnDisk(t *testing.T) {
	h := newHarness(t).unlocked(t)
	if _, err := h.app.Vault.AddPassword("db", "dba", "OLD-SECRET"); err != nil {
		t.Fatal(err)
	}
	before := h.core.Vault.Secrets()
	if len(before) != 1 {
		t.Fatalf("setup: %d secrets", len(before))
	}
	if err := h.app.Vault.ResetVault("RESET"); err != nil {
		t.Fatal(err)
	}
	// reopen from disk: nothing of the vault may be left
	c2, err := testCore(t, h.core.Dir, nil)
	if err != nil {
		t.Fatal(err)
	}
	if c2.Vault.Status().Exists || len(c2.Vault.Secrets()) != 0 {
		t.Fatal("vault data survived a reset")
	}
}

func TestResetOnFreshInstallIsHarmless(t *testing.T) {
	h := newHarness(t)
	if err := h.app.Vault.ResetVault("RESET"); err != nil {
		t.Fatalf("reset with no vault: %v", err)
	}
	if err := h.app.Vault.Create(masterPW); err != nil {
		t.Fatal(err)
	}
}

func TestSettingsGeneralAccountAndShortcuts(t *testing.T) {
	h := newHarness(t)
	s := h.app.Settings
	d := s.Get()
	if d.Zoom != 100 || d.ConfirmTabClose || d.ReduceMotion || !d.AskProtocol || !d.BiometricOnOpen || !d.AutoUpdateCheck || d.Shortcuts == nil || len(d.Shortcuts) != 0 || d.AccountName != "" {
		t.Fatalf("defaults: %+v", d)
	}
	bad := map[string]func(*Settings){
		"zoom low":      func(x *Settings) { x.Zoom = 50 },
		"zoom high":     func(x *Settings) { x.Zoom = 300 },
		"name long":     func(x *Settings) { x.AccountName = strings.Repeat("n", 81) },
		"name newline":  func(x *Settings) { x.AccountName = "a\nb" },
		"email":         func(x *Settings) { x.AccountEmail = "not-an-email" },
		"email long":    func(x *Settings) { x.AccountEmail = strings.Repeat("a", 120) + "@x.io" },
		"shortcut":      func(x *Settings) { x.Shortcuts = map[string]string{"a": "K"} },
		"shortcut dupe": func(x *Settings) { x.Shortcuts = map[string]string{"a": "Mod+K", "b": "Mod+K"} },
	}
	for name, mutate := range bad {
		in := goodSettings()
		mutate(&in)
		if _, err := s.Save(in); err == nil {
			t.Errorf("%s accepted", name)
		}
	}
	in := goodSettings()
	in.Zoom, in.ConfirmTabClose, in.ReduceMotion, in.AskProtocol, in.BiometricOnOpen = 120, false, true, true, false
	in.AccountName, in.AccountEmail = "  Vu Nguyen  ", " me@example.com "
	in.Shortcuts = map[string]string{"open_settings": "Mod+Shift+,", "new_connection": "Mod+T"}
	got, err := s.Save(in)
	if err != nil {
		t.Fatal(err)
	}
	if got.AccountName != "Vu Nguyen" || got.AccountEmail != "me@example.com" {
		t.Fatalf("not trimmed: %+v", got)
	}
	in.Shortcuts["injected_later"] = "Mod+J" // the saved copy must not alias the caller's map
	if _, ok := s.Get().Shortcuts["injected_later"]; ok {
		t.Fatal("settings alias the caller's shortcut map")
	}
	c2, err := testCore(t, h.core.Dir, nil)
	if err != nil {
		t.Fatal(err)
	}
	g := c2.settings
	if g.Zoom != 120 || g.BiometricOnOpen || g.ConfirmTabClose || !g.ReduceMotion || g.AccountEmail != "me@example.com" || g.Shortcuts["open_settings"] != "Mod+Shift+," {
		t.Fatalf("not persisted: %+v", g)
	}
}

func TestOldSettingsWithoutShortcutsGetsNonNilMap(t *testing.T) {
	dir := t.TempDir()
	os.MkdirAll(filepath.Join(dir, "data"), 0o700)
	os.WriteFile(filepath.Join(dir, "data", "settings.json"), []byte(`{"theme":"dark","font_size":14}`), 0o600)
	c, err := testCore(t, dir, nil)
	if err != nil {
		t.Fatal(err)
	}
	if c.settings.Shortcuts == nil || c.settings.Zoom != 100 || c.settings.ConfirmTabClose { // closing a tab does not ask unless asked to
		t.Fatalf("%+v", c.settings)
	}
	b, _ := json.Marshal(New(c).Settings.Get())
	if strings.Contains(string(b), `"shortcuts":null`) {
		t.Fatalf("shortcuts marshals to null: %s", b)
	}
}

// The first connection reveals the server type: it is stored on the host (icon), announced to the UI,
// and not asked again.
func TestFirstConnectionLearnsTheServerType(t *testing.T) {
	h := newHarness(t).unlocked(t)
	srv, err := testssh.Start(testssh.Config{User: "root", Password: "pw", ExecReply: "Linux\n---VUTTY---\nPRETTY_NAME=\"Ubuntu 24.04\"\nID=ubuntu\nID_LIKE=debian\n"})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(srv.Close)
	host := h.sshHost(t, "web", srv, "")
	if host.OS != "" {
		t.Fatalf("a new host has no type yet: %q", host.OS)
	}
	sid, err := h.open(host.ID, 80, 24)
	if err != nil {
		t.Fatal(err)
	}
	h.trust(t, sid)
	h.rec.wait(t, "term:ready:"+sid)
	h.rec.wait(t, "hosts:changed")
	got, _ := h.app.Core.Store.GetHost(host.ID)
	if got.OS != "ubuntu" {
		t.Fatalf("the server type should be ubuntu, got %q", got.OS)
	}
	// editing the host in the form (which does not know the type) keeps it
	edit := got
	edit.OS, edit.Label = "", "web-renamed"
	saved, err := h.app.Host.SaveHost(edit)
	if err != nil || saved.OS != "ubuntu" {
		t.Fatalf("%+v %v", saved, err)
	}
}

// A server that refuses commands can still be told apart by its SSH version string.
func TestServerTypeFallsBackToTheSSHVersionString(t *testing.T) {
	h := newHarness(t).unlocked(t)
	srv, err := testssh.Start(testssh.Config{User: "root", Password: "pw", Version: "OpenSSH_9.2p1 Debian-2+deb12u3"})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(srv.Close)
	host := h.sshHost(t, "old", srv, "")
	sid, err := h.open(host.ID, 80, 24)
	if err != nil {
		t.Fatal(err)
	}
	h.trust(t, sid)
	h.rec.wait(t, "hosts:changed")
	if got, _ := h.app.Core.Store.GetHost(host.ID); got.OS != "debian" {
		t.Fatalf("got %q", got.OS)
	}
}

// A server that tells us nothing leaves the type empty and does not announce a change.
func TestUnknownServerTypeStaysEmpty(t *testing.T) {
	h := newHarness(t).unlocked(t)
	srv := startServer(t)
	host := h.sshHost(t, "mystery", srv, "")
	sid, err := h.open(host.ID, 80, 24)
	if err != nil {
		t.Fatal(err)
	}
	h.trust(t, sid)
	h.rec.wait(t, "term:ready:"+sid)
	time.Sleep(300 * time.Millisecond)
	if got, _ := h.app.Core.Store.GetHost(host.ID); got.OS != "" || h.rec.count("hosts:changed") != 0 {
		t.Fatalf("os=%q changes=%d", got.OS, h.rec.count("hosts:changed"))
	}
}

func TestSFTPConnectionAlsoLearnsTheServerType(t *testing.T) {
	h := newHarness(t).unlocked(t)
	srv, err := testssh.Start(testssh.Config{User: "root", Password: "pw", SFTP: true, ExecReply: "FreeBSD\n---VUTTY---\n"})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(srv.Close)
	host := h.sshHost(t, "bsd", srv, "")
	done := make(chan error, 1)
	go func() { _, err := h.app.Sftp.Open(host.ID, "sftp-1"); done <- err }()
	h.trust(t, "sftp-1")
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	h.rec.wait(t, "hosts:changed")
	if got, _ := h.app.Core.Store.GetHost(host.ID); got.OS != "freebsd" {
		t.Fatalf("got %q", got.OS)
	}
}

func TestHighlightOutputIsOnForNewAndOldSettingsFilesAndCanBeSwitchedOff(t *testing.T) {
	dir := t.TempDir()
	os.MkdirAll(filepath.Join(dir, "data"), 0o700)
	os.WriteFile(filepath.Join(dir, "data", "settings.json"), []byte(`{"theme":"dark","font_size":14}`), 0o600)
	c, err := testCore(t, dir, nil)
	if err != nil {
		t.Fatal(err)
	}
	app := New(c)
	if !app.Settings.Get().Highlight {
		t.Fatal("a settings file from before this option existed keeps the feature on")
	}
	s := app.Settings.Get()
	s.Highlight = false
	saved, err := app.Settings.Save(s)
	if err != nil || saved.Highlight {
		t.Fatalf("%+v %v", saved, err)
	}
	c2, err := testCore(t, dir, nil)
	if err != nil {
		t.Fatal(err)
	}
	if New(c2).Settings.Get().Highlight {
		t.Fatal("switched off must survive a restart")
	}
}

func TestGpuRendererIsOnForNewAndOldSettingsFilesAndCanBeSwitchedOff(t *testing.T) {
	dir := t.TempDir()
	os.MkdirAll(filepath.Join(dir, "data"), 0o700)
	os.WriteFile(filepath.Join(dir, "data", "settings.json"), []byte(`{"theme":"dark","font_size":14}`), 0o600)
	c, err := testCore(t, dir, nil)
	if err != nil {
		t.Fatal(err)
	}
	app := New(c)
	if !app.Settings.Get().GpuRenderer {
		t.Fatal("a settings file from before this option existed keeps WebGL on")
	}
	s := app.Settings.Get()
	s.GpuRenderer = false
	saved, err := app.Settings.Save(s)
	if err != nil || saved.GpuRenderer {
		t.Fatalf("%+v %v", saved, err)
	}
	c2, err := testCore(t, dir, nil)
	if err != nil {
		t.Fatal(err)
	}
	if New(c2).Settings.Get().GpuRenderer {
		t.Fatal("switched off must survive a restart")
	}
}

func TestTerminalMouseSettingsDefaultsAndValidation(t *testing.T) {
	dir := t.TempDir()
	os.MkdirAll(filepath.Join(dir, "data"), 0o700)
	os.WriteFile(filepath.Join(dir, "data", "settings.json"), []byte(`{"theme":"dark","font_size":14}`), 0o600)
	c, err := testCore(t, dir, nil)
	if err != nil {
		t.Fatal(err)
	}
	app := New(c)
	got := app.Settings.Get()
	if !got.CopyOnSelect || got.RightClick != "paste" {
		t.Fatalf("copy on select and right-click paste are on for a settings file from before they existed: %+v", got)
	}
	for _, mode := range []string{"paste", "menu", "none"} {
		in := app.Settings.Get()
		in.RightClick = mode
		in.CopyOnSelect = mode != "none"
		saved, err := app.Settings.Save(in)
		if err != nil || saved.RightClick != mode || saved.CopyOnSelect != (mode != "none") {
			t.Fatalf("%s: %+v %v", mode, saved, err)
		}
	}
	for _, bad := range []string{"", "copy", "PASTE", "paste "} {
		in := app.Settings.Get()
		in.RightClick = bad
		if _, err := app.Settings.Save(in); err == nil {
			t.Errorf("right click %q must be refused", bad)
		}
	}
	if app.Settings.Get().RightClick != "none" {
		t.Fatal("a refused save changes nothing")
	}
	c2, _ := testCore(t, dir, nil)
	if g := New(c2).Settings.Get(); g.RightClick != "none" || g.CopyOnSelect {
		t.Fatalf("persisted: %+v", g)
	}
}

func TestSyncThroughAFolderEndToEnd(t *testing.T) {
	dir := t.TempDir()
	a := newHarness(t).unlocked(t)
	srv := startServer(t)
	host := a.sshHost(t, "drive-host", srv, "")
	if err := a.app.Sync.ConfigureFolder("relative/dir"); err == nil {
		t.Fatal("a relative folder was accepted")
	}
	if err := a.app.Sync.ConfigureFolder(dir); err != nil {
		t.Fatal(err)
	}
	if err := a.app.Sync.SyncNow(); err != nil {
		t.Fatal(err)
	}
	if st := a.app.Sync.Status(); st.Folder != dir || st.RepoURL != "" || st.LastSync.IsZero() {
		t.Fatalf("%+v", st)
	}
	b := newHarness(t)
	if err := b.app.Sync.ConfigureFolder(dir); err != nil {
		t.Fatal(err)
	}
	if err := b.app.Sync.JoinExisting(masterPW); err != nil {
		t.Fatal(err)
	}
	if got, err := b.app.Host.GetHost(host.ID); err != nil || got.Label != "drive-host" {
		t.Fatalf("%v %+v", err, got)
	}
}

// ---- editing an identity ----

func TestUpdateIdentityRenamesAndReplacesAPasswordWhereItIs(t *testing.T) {
	h := newHarness(t).unlocked(t)
	id, err := h.app.Vault.AddPassword("old name", "root", "first-secret")
	if err != nil {
		t.Fatal(err)
	}
	host, _ := h.app.Host.SaveHost(modelHost("pw-host", 22, id.ID))

	// the name and the user change, the password stays when none is given
	up, err := h.app.Vault.UpdateIdentity(id.ID, "  new name ", "admin", "", "", "", "")
	if err != nil {
		t.Fatal(err)
	}
	if up.ID != id.ID || up.Name != "new name" || up.Username != "admin" || up.SecretRef != id.SecretRef {
		t.Fatalf("%+v", up)
	}
	if got, _ := h.core.Vault.GetSecret(up.SecretRef); string(got) != "first-secret" {
		t.Fatalf("the password changed by itself: %q", got)
	}
	// a new password replaces the old one in the same record
	if _, err := h.app.Vault.UpdateIdentity(id.ID, "new name", "admin", "second-secret", "", "", ""); err != nil {
		t.Fatal(err)
	}
	if got, _ := h.core.Vault.GetSecret(id.SecretRef); string(got) != "second-secret" {
		t.Fatalf("not replaced: %q", got)
	}
	// the host that used it still does
	if x, _ := h.app.Host.GetHost(host.ID); x.IdentityID != id.ID {
		t.Fatalf("the host lost its identity: %+v", x)
	}
	if len(h.app.Vault.ListIdentities()) != 1 {
		t.Fatal("editing made a second identity")
	}
	if _, err := h.app.Vault.UpdateIdentity(id.ID, "  ", "admin", "", "", "", ""); err == nil {
		t.Fatal("an empty name was accepted")
	}
	if _, err := h.app.Vault.UpdateIdentity("missing", "x", "", "", "", "", ""); err == nil {
		t.Fatal("an unknown identity was accepted")
	}
}

func TestUpdateIdentityReplacesAKeyAndTheHostConnectsWithTheNewOne(t *testing.T) {
	h := newHarness(t).unlocked(t)
	oldPriv, _, _ := vault.GenerateEd25519("old")
	id, err := h.app.Vault.AddKeyPEM("srv", string(oldPriv), "")
	if err != nil {
		t.Fatal(err)
	}
	newPriv, newPub, _ := vault.GenerateEd25519("new")
	pk, _, _, _, _ := ssh.ParseAuthorizedKey([]byte(newPub))
	srv, _ := startKeyServer(t, pk) // trusts only the new key
	host, _ := h.app.Host.SaveHost(modelHost("keyed", srv.Port(), id.ID))

	// a bad key changes nothing
	if _, err := h.app.Vault.UpdateIdentity(id.ID, "srv", "", "not a key", "", "", ""); err == nil {
		t.Fatal("a bad key was accepted")
	}
	if x, _ := h.app.Vault.PublicKey(id.ID); x != id.PublicKey {
		t.Fatal("a refused key changed the identity")
	}
	up, err := h.app.Vault.UpdateIdentity(id.ID, "srv", "", string(newPriv), "", "", "")
	if err != nil {
		t.Fatal(err)
	}
	if up.ID != id.ID || up.SecretRef != id.SecretRef || up.PublicKey == id.PublicKey {
		t.Fatalf("%+v", up)
	}
	sid, _ := h.open(host.ID, 80, 24)
	h.trust(t, sid)
	h.rec.waitOutput(t, sid, "READY") // the host, untouched, now logs in with the new key
}

func TestUpdateIdentityOfAnAgentIdentityAndOfALockedVault(t *testing.T) {
	h := newHarness(t).unlocked(t)
	ag, _ := h.app.Vault.AddAgent("agent", "me")
	up, err := h.app.Vault.UpdateIdentity(ag.ID, "agent 2", "you", "ignored", "", "", "")
	if err != nil || up.Name != "agent 2" || up.Username != "you" || up.SecretRef != "" {
		t.Fatalf("%+v %v", up, err)
	}
	pw, _ := h.app.Vault.AddPassword("p", "u", "x")
	h.app.Vault.Lock()
	if _, err := h.app.Vault.UpdateIdentity(pw.ID, "p", "u", "new", "", "", ""); err == nil {
		t.Fatal("a secret was replaced in a locked vault")
	}
	if _, err := h.app.Vault.UpdateIdentity(pw.ID, "renamed", "u", "", "", "", ""); err != nil {
		t.Fatalf("renaming needs no vault key: %v", err) // only the secret is sealed
	}
}

func TestSettingsTerminalBackgroundAndCharacter(t *testing.T) {
	h := newHarness(t)
	s := h.app.Settings
	d := s.Get()
	if d.TerminalBackground != "" || d.TerminalBackgroundOpacity != 15 || !d.AssistantMascot || d.AssistantCharacter != "robot" {
		t.Fatalf("defaults: %+v", d)
	}
	in := goodSettings()
	in.TerminalBackground, in.TerminalBackgroundOpacity, in.AssistantCharacter = "  /pics/bg.png ", 99, "mecha"
	got, err := s.Save(in)
	if err != nil || got.TerminalBackground != "/pics/bg.png" || got.TerminalBackgroundOpacity != 60 || got.AssistantCharacter != "mecha" {
		t.Fatalf("got %+v, %v", got, err)
	}
	in.TerminalBackgroundOpacity, in.AssistantCharacter = 0, "dragon"
	if got, _ = s.Save(in); got.TerminalBackgroundOpacity != 5 || got.AssistantCharacter != "robot" {
		t.Fatalf("out of range values must be brought back: %+v", got)
	}
	in.AssistantCharacter = "cat" // replaced by the Shiba
	if got, _ = s.Save(in); got.AssistantCharacter != "shiba" {
		t.Fatalf("a replaced character must carry over: %+v", got)
	}
	in.AssistantCharacter = "panda" // dropped
	if got, _ = s.Save(in); got.AssistantCharacter != "robot" {
		t.Fatalf("a dropped character must become the robot: %+v", got)
	}
}

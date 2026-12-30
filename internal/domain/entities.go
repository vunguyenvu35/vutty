// Package domain holds the plain data types shared by all Vutty packages.
// None of these types ever contain decrypted secrets.
package domain

import (
	"time"

	"github.com/google/uuid"
)

type Env string

const (
	EnvDev     Env = "dev"
	EnvStaging Env = "staging"
	EnvProd    Env = "prod"
)

type AuthType string

const (
	AuthKey      AuthType = "key"
	AuthPassword AuthType = "password"
	AuthAgent    AuthType = "agent"
)

type ForwardType string

const (
	ForwardLocal   ForwardType = "local"
	ForwardRemote  ForwardType = "remote"
	ForwardDynamic ForwardType = "dynamic"
)

type SecretKind string

const (
	SecretPrivateKey SecretKind = "private_key"
	SecretPassword   SecretKind = "password"
	SecretPassphrase SecretKind = "passphrase"
	SecretKubeconfig SecretKind = "kubeconfig"
)

// Meta is embedded in every synced record: UUID v7 id, last update time and a
// tombstone marker so deletes propagate between machines.
type Meta struct {
	ID        string     `json:"id"`
	UpdatedAt time.Time  `json:"updated_at"`
	DeletedAt *time.Time `json:"deleted_at,omitempty"`
}

func (m Meta) Deleted() bool { return m.DeletedAt != nil }

// NewID returns a UUID v7 string.
func NewID() string {
	id, err := uuid.NewV7()
	if err != nil {
		return uuid.NewString()
	}
	return id.String()
}

type Group struct {
	Meta
	Name      string    `json:"name"`
	ParentID  string    `json:"parent_id,omitempty"`
	Kind      GroupKind `json:"kind,omitempty"` // the page it belongs to: hosts (""), k8s, redis or s3
	Color     string    `json:"color,omitempty"`
	SortOrder int       `json:"sort_order"`
}

type Host struct {
	Meta
	Label        string    `json:"label"`
	GroupID      string    `json:"group_id,omitempty"`
	Hostname     string    `json:"hostname"`
	Port         int       `json:"port"`
	Username     string    `json:"username"`
	IdentityID   string    `json:"identity_id,omitempty"`
	JumpHostID   string    `json:"jump_host_id,omitempty"`
	Env          Env       `json:"env,omitempty"`
	Tags         []string  `json:"tags,omitempty"`
	KeepaliveSec int       `json:"keepalive_sec"`
	CreatedAt    time.Time `json:"created_at"`
	// ForwardAgent lets this host use the keys of the user's ssh-agent (or the key of this host's identity when there is
	// no agent) to sign in to other machines, for as long as the connection lasts (ssh -A). Anyone with root on the host
	// can use those keys too: it is off unless the user turns it on for a host they trust.
	ForwardAgent bool `json:"forward_agent,omitempty"`
	// OS is the server type learned on the first connection (see ParseOS); it picks the host's icon.
	OS string `json:"os,omitempty"`
	// Telnet: the host can also be reached with Telnet on TelnetPort (unencrypted: opt in per host).
	TelnetEnabled bool `json:"telnet_enabled,omitempty"`
	TelnetPort    int  `json:"telnet_port,omitempty"`
	// TelnetUsername is typed at the Telnet login prompt (empty: the host's user name). The password is in the
	// vault (see TelnetSecretRef). TelnetEncoding is "" or "utf-8" (the default), or "iso-8859-1".
	TelnetUsername string `json:"telnet_username,omitempty"`
	TelnetEncoding string `json:"telnet_encoding,omitempty"`
	// FTP: the host can also be reached with FTP (plain, or FTPS: explicit TLS or implicit TLS) on FTPPort, to browse and
	// transfer files in the SFTP tab. Plain FTP is unencrypted: opt in per host. FTPUsername is the login (empty: the host's user name);
	// the password is in the vault (see FTPSecretRef).
	FTPEnabled  bool   `json:"ftp_enabled,omitempty"`
	FTPPort     int    `json:"ftp_port,omitempty"`
	FTPSecurity string `json:"ftp_security,omitempty"` // "" (plain), "explicit" (FTPS, AUTH TLS) or "implicit" (FTPS on its own port)
	FTPUsername string `json:"ftp_username,omitempty"`
	// MoshEnabled offers Mosh on the protocol screen. It is off until the host has mosh-server, so a host that never had it is not
	// offered a protocol that can only fail.
	MoshEnabled bool `json:"mosh_enabled,omitempty"`
	// RDP: the host can also be reached with Remote Desktop on RDPPort; Vutty opens the system's own client for it (it does not draw the
	// desktop itself). The password is never kept: the client asks for it.
	RDPEnabled  bool   `json:"rdp_enabled,omitempty"`
	RDPPort     int    `json:"rdp_port,omitempty"`
	RDPUsername string `json:"rdp_username,omitempty"`
	// VNC: the host can also be reached with VNC on VNCPort, drawn in a tab of the app. VNCViaSSH takes the connection through the SSH login
	// (the usual way: a VNC server listens on the host itself and has no encryption of its own). The VNC password is asked for in the tab
	// and never kept.
	VNCEnabled bool `json:"vnc_enabled,omitempty"`
	VNCPort    int  `json:"vnc_port,omitempty"`
	VNCViaSSH  bool `json:"vnc_via_ssh,omitempty"`
	// TerminalTheme is this host's own colour theme (an id from the UI catalogue); empty follows Settings.
	TerminalTheme string `json:"terminal_theme,omitempty"`
	// AIPolicy is the AI assistant switch for this host: "" (off on prod hosts, ask elsewhere), off, ask or on.
	AIPolicy string `json:"ai_policy,omitempty"`
	// BackupPath is a folder on the server where its backups land: the Panel shows how old the newest file in it is.
	BackupPath string `json:"backup_path,omitempty"`
}

type PortForward struct {
	Meta
	Label     string      `json:"label,omitempty"`
	HostID    string      `json:"host_id"`
	Type      ForwardType `json:"type"`
	BindAddr  string      `json:"bind_addr"`
	BindPort  int         `json:"bind_port"`
	DestHost  string      `json:"dest_host,omitempty"`
	DestPort  int         `json:"dest_port,omitempty"`
	AutoStart bool        `json:"auto_start"`
	// AllowPublicBind must be set explicitly to bind anything but loopback.
	AllowPublicBind bool `json:"allow_public_bind,omitempty"`
}

// Identity is metadata only; the secret lives in the vault under SecretRef.
type Identity struct {
	Meta
	Name      string   `json:"name"`
	Username  string   `json:"username,omitempty"`
	AuthType  AuthType `json:"auth_type"`
	SecretRef string   `json:"secret_ref,omitempty"`
	PublicKey string   `json:"public_key,omitempty"`
	// Certificate is an OpenSSH user certificate for the key (public, not a secret): the server trusts the
	// authority that signed it instead of listing the key.
	Certificate string `json:"certificate,omitempty"`
}

// Secret is an encrypted record stored in vault.json.
type Secret struct {
	Meta
	Kind       SecretKind `json:"kind"`
	Ciphertext []byte     `json:"ciphertext"`
	Nonce      []byte     `json:"nonce"`
}

// HostFilter narrows ListHosts. Empty fields match everything.
type HostFilter struct {
	Query   string `json:"query"`
	GroupID string `json:"group_id"`
	Env     Env    `json:"env"`
	Tag     string `json:"tag"`
}

// Data is the content of hosts.json.
type Data struct {
	Version    int           `json:"version"`
	Groups     []Group       `json:"groups"`
	Hosts      []Host        `json:"hosts"`
	Forwards   []PortForward `json:"forwards"`
	Identities []Identity    `json:"identities"`
	Snippets   []Snippet     `json:"snippets"`
	Clusters   []Cluster     `json:"clusters"`
	RedisConns []RedisConn   `json:"redis_conns"`
	S3Conns    []S3Conn      `json:"s3_conns"`
}

// Snippet is a reusable shell script. It is plain text (not a secret) and syncs with the other records.
type Snippet struct {
	Meta
	Label       string `json:"label"`
	Description string `json:"description,omitempty"`
	Script      string `json:"script"`
}

// Cluster is a Kubernetes cluster reached with a kubeconfig that someone gave the user, with no SSH host in between. The kubeconfig
// itself is a secret of the vault (SecretRef): it holds the credentials of the cluster, so it never reaches the interface.
type Cluster struct {
	Meta
	Label   string `json:"label"`
	GroupID string `json:"group_id,omitempty"`
	Env     Env    `json:"env,omitempty"`
	// SecretRef is the vault secret that holds the kubeconfig.
	SecretRef string `json:"secret_ref,omitempty"`
	// Context is the one chosen when the kubeconfig was added ("" asks each time).
	Context string `json:"context,omitempty"`
	// DefaultNamespace is the namespace the cluster opens on ("" shows all of them, where the login may list them).
	DefaultNamespace string `json:"default_namespace,omitempty"`
	// Server is the address of that context's API server, for display only.
	Server string `json:"server,omitempty"`
	// ApprovedExec are the login programs (a whole command line each) that the user agreed to run for this cluster.
	ApprovedExec []string  `json:"approved_exec,omitempty"`
	CreatedAt    time.Time `json:"created_at"`
}

// RedisConn is a Redis, or Redis Cluster, reached directly by address, with no SSH host in between — for a managed or
// cloud Redis. The password, when there is one, is a secret of the vault (SecretRef): it never reaches the interface.
type RedisConn struct {
	Meta
	Label   string `json:"label"`
	GroupID string `json:"group_id,omitempty"`
	Env     Env    `json:"env,omitempty"`
	// Addresses are the seed host:port(s) to connect to, comma-separated (more than one only matters for a cluster's
	// other seed nodes; the first is what Open actually dials).
	Addresses string `json:"addresses"`
	Username  string `json:"username,omitempty"`
	// SecretRef is the vault secret holding the password, when there is one.
	SecretRef string    `json:"secret_ref,omitempty"`
	TLS       bool      `json:"tls,omitempty"`
	DB        int       `json:"db,omitempty"`
	CreatedAt time.Time `json:"created_at"`
}

// S3Conn is an object storage that speaks the S3 protocol (Amazon S3, Cloudflare R2, MinIO, Wasabi, DigitalOcean Spaces…),
// browsed in the file screen like a host. The secret access key is a secret of the vault (SecretRef): it never reaches the
// interface. With Profile set, the keys are read from that profile of ~/.aws/credentials instead, each time it is opened.
type S3Conn struct {
	Meta
	Label   string `json:"label"`
	GroupID string `json:"group_id,omitempty"`
	Env     Env    `json:"env,omitempty"`
	// Provider is a hint for the form and the icon: aws, r2, minio, wasabi, spaces, b2 or custom.
	Provider string `json:"provider,omitempty"`
	// Endpoint is host[:port] of the service ("" is Amazon S3: s3.amazonaws.com).
	Endpoint string `json:"endpoint,omitempty"`
	Region   string `json:"region,omitempty"`
	// AccessKey is the access key id (not a secret on its own); the secret key is in the vault.
	AccessKey string `json:"access_key,omitempty"`
	SecretRef string `json:"secret_ref,omitempty"`
	// Profile, when set, takes the keys from that profile of ~/.aws/credentials rather than from AccessKey and the vault.
	Profile string `json:"profile,omitempty"`
	// Insecure talks plain HTTP (a MinIO on a private network); otherwise HTTPS.
	Insecure bool `json:"insecure,omitempty"`
	// PathStyle asks for https://endpoint/bucket/key rather than https://bucket.endpoint/key (MinIO and most self-hosted ones).
	PathStyle bool `json:"path_style,omitempty"`
	// Bucket, when set, is the only bucket shown: for keys that may not list buckets.
	Bucket string `json:"bucket,omitempty"`
	// ViaHostID, when set, reaches the endpoint through that saved host's SSH connection (a storage on a private network).
	ViaHostID string `json:"via_host_id,omitempty"`
	// ReadOnly hides every action that changes something.
	ReadOnly  bool      `json:"read_only,omitempty"`
	CreatedAt time.Time `json:"created_at"`
}

// RemoteEntry is one item of a remote directory listing (SFTP).
type RemoteEntry struct {
	Name    string    `json:"name"`
	Path    string    `json:"path"`
	Size    int64     `json:"size"`
	Mode    string    `json:"mode"` // e.g. "drwxr-xr-x"
	ModTime time.Time `json:"mod_time"`
	IsDir   bool      `json:"is_dir"`
	IsLink  bool      `json:"is_link"`
	// Class is the storage class of an object in an S3 storage ("" elsewhere); the list shows it where SFTP shows permissions.
	Class string `json:"class,omitempty"`
}

// ActivityEntry is one line of the activity log: something that happened that the user may want to look up
// later (a connection, a transfer, a forward, an unlock). It never contains a secret.
type ActivityEntry struct {
	ID        int64     `json:"id"`
	At        time.Time `json:"at"`
	Kind      string    `json:"kind"`
	HostID    string    `json:"host_id,omitempty"`
	HostLabel string    `json:"host_label,omitempty"`
	Message   string    `json:"message"`
	OK        bool      `json:"ok"`
}

// Activity kinds.
const (
	ActConnect    = "connect"
	ActDisconnect = "disconnect"
	ActHostKey    = "hostkey"
	ActForward    = "forward"
	ActSFTP       = "sftp"
	ActTransfer   = "transfer"
	ActVault      = "vault"
	ActSync       = "sync"
	ActAssistant  = "assistant"
)

// ActivityFilter narrows the log. Empty fields match everything.
type ActivityFilter struct {
	Kinds []string `json:"kinds"`
	Query string   `json:"query"`
	Limit int      `json:"limit"`
}

// TelnetSecretRef is where the vault keeps the Telnet password of a host.
func TelnetSecretRef(hostID string) string { return "telnet:" + hostID }

// FTPSecretRef is where the vault keeps the FTP password of a host.
func FTPSecretRef(hostID string) string { return "ftp:" + hostID }

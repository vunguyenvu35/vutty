package usecase

import (
	"errors"
	"path/filepath"
	"regexp"
	"slices"
	"strings"

	"github.com/google/uuid"
)

// Services is the full set of use cases, built around one Core.
type Services struct {
	Core      *Core
	Host      *HostService
	Vault     *VaultService
	Session   *SessionService
	Forward   *ForwardService
	Sync      *SyncService
	ImportExp *ImportExportService
	Snippet   *SnippetService
	Sftp      *SftpService
	Local     *LocalService
	Serial    *SerialService
	Log       *LogService
	KnownHost *KnownHostsService
	Settings  *SettingsService
	Assistant *AssistantService
	Exec      *ExecService
	Server    *ServerService
	Cluster   *ClusterService
	RedisConn *RedisConnService
	S3Conn    *S3ConnService
	Vnc       *VncService
}

// New builds every use case service.
func New(core *Core) *Services {
	fwd := NewForwardService(core)
	sess := NewSessionService(core, fwd)
	assist := NewAssistantService(core, sess)
	sess.OnClose = assist.ForgetSession
	settings := NewSettingsService(core)
	settings.OnClearCache = assist.ClearCache
	server := NewServerService(core)
	return &Services{
		Core:      core,
		Host:      NewHostService(core),
		Vault:     NewVaultService(core),
		Session:   sess,
		Assistant: assist,
		Forward:   fwd,
		Sync:      NewSyncService(core),
		ImportExp: NewImportExportService(core),
		Settings:  settings,
		Snippet:   NewSnippetService(core),
		Sftp:      NewSftpService(core),
		Local:     NewLocalService(),
		Serial:    NewSerialService(core),
		Log:       NewLogService(core),
		KnownHost: NewKnownHostsService(core),
		Exec:      NewExecService(core),
		Server:    server,
		Cluster:   NewClusterService(core, server),
		RedisConn: NewRedisConnService(core, server),
		S3Conn:    NewS3ConnService(core),
		Vnc:       NewVncService(core),
	}
}

// Shutdown stops forwards and sessions and locks the vault.
func (s *Services) Shutdown() {
	if g, ok := s.Core.ToolGateway.(interface{ Close() }); ok {
		g.Close()
	}
	s.Forward.StopAll()
	s.Session.CloseAll()
	s.Sftp.CloseAll()
	s.Vnc.CloseAll()
	s.Server.CloseAll()
	s.Core.Vault.Lock()
}

// SettingsService reads and writes settings.json (theme, font, auto-lock).
type SettingsService struct {
	c *Core
	// OnClearCache drops what other services remember (set where the services are built).
	OnClearCache func()
}

func NewSettingsService(c *Core) *SettingsService { return &SettingsService{c: c} }

func (s *SettingsService) Get() Settings {
	s.c.setMu.Lock()
	defer s.c.setMu.Unlock()
	return s.c.settings
}

// SessionLogFolder is the folder session logs are written to now (the one in Settings, else the default inside the data folder).
func (s *SettingsService) SessionLogFolder() string { return s.c.sessionLogDir() }

// Save updates appearance and terminal settings. Sync URL and auto-lock have dedicated methods.
func (s *SettingsService) Save(in Settings) (Settings, error) {
	if err := validateSettings(in); err != nil {
		return Settings{}, err
	}
	s.c.setMu.Lock()
	defer s.c.setMu.Unlock()
	before := s.c.settings
	s.c.settings.Theme = in.Theme
	s.c.settings.TerminalTheme = in.TerminalTheme
	s.c.settings.FontSize = in.FontSize
	s.c.settings.CursorStyle = in.CursorStyle
	s.c.settings.CursorBlink = in.CursorBlink
	s.c.settings.CopyOnSelect = in.CopyOnSelect
	s.c.settings.RightClick = in.RightClick
	s.c.settings.Scrollback = in.Scrollback
	s.c.settings.Zoom = in.Zoom
	s.c.settings.ConfirmTabClose = in.ConfirmTabClose
	s.c.settings.ConfirmProd = in.ConfirmProd
	s.c.settings.LockOnSleep = in.LockOnSleep
	s.c.settings.SessionLog = in.SessionLog
	if s.c.settings.SessionLog == "" {
		s.c.settings.SessionLog = SessionLogOff
	}
	s.c.settings.SessionLogDir = in.SessionLogDir
	s.c.settings.AskProtocol = in.AskProtocol
	s.c.settings.Language = in.Language
	if s.c.settings.Language == "" {
		s.c.settings.Language = "auto"
	}
	s.c.settings.Highlight = in.Highlight
	s.c.settings.GpuRenderer = in.GpuRenderer
	s.c.settings.ReduceMotion = in.ReduceMotion
	s.c.settings.TerminalBackground = strings.TrimSpace(in.TerminalBackground)
	s.c.settings.TerminalBackgroundOpacity = min(max(in.TerminalBackgroundOpacity, 5), 60)
	s.c.settings.AssistantMascot = in.AssistantMascot
	s.c.settings.AssistantCharacter = in.AssistantCharacter
	if to, ok := renamedCharacters[in.AssistantCharacter]; ok {
		s.c.settings.AssistantCharacter = to
	}
	if !slices.Contains(assistantCharacters, s.c.settings.AssistantCharacter) {
		s.c.settings.AssistantCharacter = "robot"
	}
	s.c.settings.AutoUpdateCheck = in.AutoUpdateCheck
	s.c.settings.applyAnalyticsConsent(in.AnalyticsConsent)
	s.c.settings.BiometricOnOpen = in.BiometricOnOpen
	s.c.settings.Suggest = in.Suggest
	s.c.settings.SuggestHost = in.SuggestHost
	s.c.settings.AccountName = strings.TrimSpace(in.AccountName)
	s.c.settings.AccountEmail = strings.TrimSpace(in.AccountEmail)
	s.c.settings.Shortcuts = cloneShortcuts(in.Shortcuts)
	if in.FontFamily != "" {
		s.c.settings.FontFamily = in.FontFamily
	}
	s.c.settings.SyncWhat = cleanSyncWhat(in.SyncWhat)
	s.c.stampPrefs(before)
	return s.c.settings, s.c.saveSettings()
}

// applyAnalyticsConsent records the answer to the statistics question. An empty or unknown answer keeps the current
// one (a window that has not loaded the settings yet must not undo a choice). "yes" makes the random id the first
// time; "no" forgets it, so a later "yes" is a new, unrelated installation.
func (s *Settings) applyAnalyticsConsent(answer string) {
	switch answer {
	case "yes":
		if s.AnalyticsID == "" {
			s.AnalyticsID = uuid.NewString()
		}
		s.AnalyticsConsent = "yes"
	case "no":
		s.AnalyticsConsent, s.AnalyticsID = "no", ""
	}
}

// assistantCharacters are the characters of the assistant in the corner of a terminal (frontend lib/assistant/Mascot.tsx)
var assistantCharacters = []string{"robot", "screenbot", "tin", "rocket", "crane", "digger", "shiba", "ghost", "slime", "mecha"}

// renamedCharacters carries a character that was replaced over to the one that took its place (owl and panda were dropped)
var renamedCharacters = map[string]string{"cat": "shiba", "owl": "robot", "panda": "robot"}

var themeID = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,39}$`)

func validateSettings(in Settings) error {
	switch in.RightClick {
	case "paste", "menu", "none":
	default:
		return errors.New("right click must be paste, menu or none")
	}
	switch in.Theme {
	case "auto", "light", "dark":
	default:
		return errors.New("theme must be auto, light or dark")
	}
	if in.TerminalTheme != "auto" && !themeID.MatchString(in.TerminalTheme) {
		return errors.New("invalid terminal theme")
	}
	if in.FontSize < 8 || in.FontSize > 40 {
		return errors.New("font size must be between 8 and 40")
	}
	switch in.CursorStyle {
	case "block", "bar", "underline":
	default:
		return errors.New("cursor style must be block, bar or underline")
	}
	if in.Scrollback < 500 || in.Scrollback > 100000 {
		return errors.New("scrollback must be between 500 and 100000 lines")
	}
	if in.Zoom < 80 || in.Zoom > 160 {
		return errors.New("zoom must be between 80 and 160 percent")
	}
	switch in.Language {
	case "", "auto", "en", "vi", "ja", "zh":
	default:
		return errors.New("language must be auto, en, vi, ja or zh")
	}
	switch in.SessionLog {
	case "", SessionLogOff, SessionLogProd, SessionLogAll:
	default:
		return errors.New("session logs must be off, prod or all")
	}
	if d := in.SessionLogDir; d != "" && (len(d) > 1024 || strings.ContainsRune(d, 0) || !filepath.IsAbs(d)) {
		return errors.New("the folder for session logs must be an absolute path")
	}
	if err := validateAccount(in.AccountName, in.AccountEmail); err != nil {
		return err
	}
	if err := ValidateShortcuts(in.Shortcuts); err != nil {
		return err
	}
	if len(in.FontFamily) > 200 || strings.ContainsAny(in.FontFamily, "{};<>\n\r") {
		return errors.New("invalid font family")
	}
	return nil
}

func cloneShortcuts(in map[string]string) map[string]string {
	out := make(map[string]string, len(in))
	for k, v := range in {
		out[k] = v
	}
	return out
}

var emailRe = regexp.MustCompile("^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$")

func validateAccount(name, email string) error {
	name, email = strings.TrimSpace(name), strings.TrimSpace(email)
	if len(name) > 80 || strings.ContainsAny(name, "\x00\r\n\t") {
		return errors.New("account name must be at most 80 characters and a single line")
	}
	if email != "" && (len(email) > 120 || !emailRe.MatchString(email)) {
		return errors.New("enter a valid email address")
	}
	return nil
}

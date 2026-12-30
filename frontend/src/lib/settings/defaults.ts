import type {Settings} from '../types'

/** Used until the saved settings arrive, and by tests. Mirrors the backend defaults. */
export const DEFAULT_SETTINGS: Settings = {
  theme: 'dark', terminal_theme: 'auto', font_size: 13, font_family: "Menlo, Monaco, 'Courier New', monospace",
  cursor_style: 'block', cursor_blink: true, scrollback: 10000, auto_lock_minutes: 15, sync_url: '',
  language: 'auto', zoom: 100, confirm_tab_close: false, confirm_prod: true, lock_on_sleep: true, session_log: 'off', session_log_dir: '', ask_protocol: false, biometric_on_open: true, suggest: true, suggest_host: false, highlight: true, gpu_renderer: true, sync_what: ['hosts', 'keys', 'forwards', 'snippets', 'clusters', 'redis_conns', 's3_conns', 'appearance', 'terminal', 'language', 'shortcuts', 'behaviour', 'account'], copy_on_select: true, right_click: 'paste', reduce_motion: false, terminal_bg: '', terminal_bg_opacity: 15, assistant_mascot: true, assistant_character: 'robot', auto_update_check: true, analytics_consent: '', analytics_id: '', account_name: '', account_email: '', shortcuts: {},
}

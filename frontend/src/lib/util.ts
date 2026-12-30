import type {Env} from './types'

/** Decode a base64 payload (term:data events) into raw bytes for xterm. */
export function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

/** Wails rejects with a string or an Error; normalise to a message. */
export function errMsg(e: unknown): string {
  if (typeof e === 'string') return e
  if (e instanceof Error) return e.message
  try {
    return JSON.stringify(e)
  } catch {
    return String(e)
  }
}

export function parseTags(s: string): string[] {
  return Array.from(new Set(s.split(',').map(t => t.trim()).filter(Boolean)))
}

export const ENV_COLORS: Record<string, string> = {
  prod: 'var(--env-prod)',
  staging: 'var(--env-staging)',
  dev: 'var(--env-dev)',
  '': 'var(--env-none)',
}

export function envColor(env?: Env): string {
  return ENV_COLORS[env ?? ''] ?? 'var(--env-custom)'
}

export const BUILTIN_ENVS = ['dev', 'staging', 'prod'] as const

/** the CSS class that colours an environment: env-prod, env-staging, env-dev, env-custom for a name the user made up, env-none */
export function envClass(env?: Env): string {
  if (!env) return 'env-none'
  return (BUILTIN_ENVS as readonly string[]).includes(env) ? 'env-' + env : 'env-custom'
}

/** sort order by environment: prod, staging, dev, the user's own names, then none */
export function envRank(env?: Env): number {
  return ({prod: 0, staging: 1, dev: 2} as Record<string, number>)[env ?? ''] ?? (env ? 3 : 4)
}

/** what the backend keeps for a typed environment name (domain.NormalizeEnv): lower case, production spellings folded to prod */
export function normalizeEnv(v: string): string {
  const s = v.trim().toLowerCase()
  return ({production: 'prod', prd: 'prod', live: 'prod', development: 'dev', develop: 'dev', stage: 'staging', stg: 'staging'} as Record<string, string>)[s] ?? s
}

export const validEnvName = (v: string) => v === '' || (v.length <= 32 && /^[a-z0-9][a-z0-9._-]*$/.test(v))

/** the custom environment names used by these records, sorted */
export function customEnvs(...lists: {env?: Env}[][]): string[] {
  const out = new Set<string>()
  for (const l of lists) for (const x of l) if (x.env && !(BUILTIN_ENVS as readonly string[]).includes(x.env)) out.add(x.env)
  return [...out].sort()
}

export function formatAddr(h: {hostname: string; port: number; username?: string}): string {
  const base = h.port === 22 ? h.hostname : `${h.hostname}:${h.port}`
  return h.username ? `${h.username}@${base}` : base
}

/** what this computer calls its fingerprint / face unlock */
export const biometricName = () => (typeof navigator !== 'undefined' && /windows|win32|win64/i.test(navigator.platform || navigator.userAgent || '') ? 'Windows Hello' : 'Touch ID')

/**
 * Splits a command line into arguments: spaces separate them; single or double quotes keep a space inside one
 * argument (also in the middle of it, as in --name="a b"); inside double quotes a backslash escapes " and \.
 */
export function splitArgs(s: string): string[] {
  const out: string[] = []
  let cur = '', has = false, quote = ''
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (quote) {
      if (c === quote) quote = ''
      else if (quote === '"' && c === '\\' && (s[i + 1] === '"' || s[i + 1] === '\\')) cur += s[++i]
      else cur += c
    } else if (c === '"' || c === "'") { quote = c; has = true }
    else if (/\s/.test(c)) { if (has || cur) out.push(cur); cur = ''; has = false }
    else cur += c
  }
  if (has || cur) out.push(cur)
  return out
}

/** The reverse of splitArgs, for showing arguments in a text field. */
export function joinArgs(a: string[]): string {
  return a.map(x => (/[\s"']/.test(x) || x === '' ? JSON.stringify(x) : x)).join(' ')
}

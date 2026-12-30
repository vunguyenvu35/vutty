import {useMemo, useState} from 'react'
import type {ReactNode} from 'react'
import {useBackend} from '../backend'
import type {TFn} from '../i18n'
import {useT} from '../i18n'
import {formatBytes} from '../sftp/format'
import {Switch} from '../ui/Switch'
import {IconChevronDown} from '../ui/Icons'
import {Err, FilterInput, Loading, RefreshButton, useLoad} from './shared'
import type {RedisOverview as RedisOverviewData, RedisInfoSection} from '../types'

const POLL_MS = 5000
const AUTO_KEY = 'vutty.redis.autoRefresh'
const OPEN_KEY = 'vutty.redis.infoOpen'

const readAuto = () => { try { return localStorage.getItem(AUTO_KEY) !== '0' } catch { return true } }
const readOpen = (): Set<string> => { try { return new Set(JSON.parse(localStorage.getItem(OPEN_KEY) || '[]')) } catch { return new Set() } }
const store = (k: string, v: string) => { try { localStorage.setItem(k, v) } catch { /* not remembered */ } }

function uptimeText(t: TFn, sec: number): string {
  const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60)
  if (d > 0) return t('{d} d {h} h', {d, h})
  if (h > 0) return t('{h} h {m} m', {h, m})
  return t('{m} m {s} s', {m, s: sec % 60})
}

const num = (n: number) => n.toLocaleString()
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

/** text with every occurrence of q (already lower-case) marked, for the field filter */
function marked(text: string, q: string): ReactNode {
  if (!q) return text
  const lower = text.toLowerCase()
  const out: ReactNode[] = []
  let at = 0
  for (let i = lower.indexOf(q); i >= 0; i = lower.indexOf(q, at)) {
    if (i > at) out.push(text.slice(at, i))
    out.push(<mark key={i}>{text.slice(i, i + q.length)}</mark>)
    at = i + q.length
  }
  out.push(text.slice(at))
  return out
}

function Stat({label, value, sub, children}: {label: string; value: ReactNode; sub?: ReactNode; children?: ReactNode}) {
  return (
    <div className="sp-card ro-stat">
      <h3>{label}</h3>
      <div className="ro-stat-value">{value}</div>
      {sub && <div className="sp-note">{sub}</div>}
      {children}
    </div>
  )
}

/**
 * The Overview view of the Redis tab: the numbers that matter at a glance on top, then every line of INFO grouped by
 * its own sections, folded, with a filter that searches names and values across all of them. It refreshes itself every
 * few seconds while shown, unless Auto refresh is turned off (remembered); which sections are open is remembered too.
 */
export function RedisOverview({sid, visible}: {sid: string; visible: boolean}) {
  const be = useBackend()
  const t = useT()
  const [auto, setAuto] = useState(readAuto)
  const [open, setOpen] = useState<Set<string>>(readOpen)
  const [query, setQuery] = useState('')
  const {data: o, error, busy, reload} = useLoad<RedisOverviewData>(() => be.server.redisOverview(sid), visible && auto ? POLL_MS : null)

  const q = query.trim().toLowerCase()
  const shown = useMemo<RedisInfoSection[]>(() => {
    const sections = o?.sections ?? []
    if (!q) return sections
    return sections
      .map(s => (s.name.toLowerCase().includes(q) ? s : {...s, fields: s.fields.filter(f => f.key.toLowerCase().includes(q) || f.value.toLowerCase().includes(q))}))
      .filter(s => s.fields.length > 0)
  }, [o, q])

  if (!o) return <><Err error={error} />{!error && <Loading kind="overview" what={t('Loading…')} />}</>

  const changeAuto = (v: boolean) => { setAuto(v); store(AUTO_KEY, v ? '1' : '0') }
  const changeOpen = (next: Set<string>) => { setOpen(next); store(OPEN_KEY, JSON.stringify([...next])) }
  const toggle = (name: string) => { const n = new Set(open); n.has(name) ? n.delete(name) : n.add(name); changeOpen(n) }
  const total = o.keyspace_hits + o.keyspace_misses
  const hitRate = total > 0 ? (o.keyspace_hits / total) * 100 : null
  const memPct = o.max_memory > 0 ? Math.min(100, (o.used_memory / o.max_memory) * 100) : null
  const fieldCount = shown.reduce((n, s) => n + s.fields.length, 0)
  const product = o.server_name ? `${cap(o.server_name)} ${o.server_version}` : `Redis ${o.version}`

  return (
    <div className="sp-view fill ro">
      <div className="ro-head">
        <div className="ro-title">
          <h2>{product}</h2>
          <span className="sp-note">{o.server_name ? t('compatible with Redis {version}', {version: o.version}) : t('{mode} · {role}', {mode: o.mode, role: o.role || '?'})}</span>
        </div>
        <div className="ro-actions">
          <label className="ro-auto">
            <Switch checked={auto} onChange={changeAuto} label={t('Auto refresh')} />
            <span>{t('Auto refresh')}</span>
          </label>
          <RefreshButton busy={busy} onReload={reload} />
        </div>
      </div>
      <Err error={error} />

      <div className="ro-stats">
        <Stat label={t('Version')} value={o.version || '—'} sub={o.server_name ? product : undefined} />
        <Stat label={t('Mode')} value={o.mode} />
        <Stat label={t('Uptime')} value={uptimeText(t, o.uptime_sec)} />
        <Stat label={t('Clients')} value={num(o.connected_clients)} />
        <Stat label={t('Memory')} value={o.used_memory_human || formatBytes(o.used_memory)}
          sub={o.max_memory > 0 ? t('of {max} ({pct}%)', {max: o.max_memory_human || formatBytes(o.max_memory), pct: Math.round(memPct ?? 0)}) : t('no limit set')}>
          {memPct !== null && <div className="ro-meter" aria-hidden="true"><span className={memPct >= 90 ? 'hot' : memPct >= 75 ? 'warm' : ''} style={{width: memPct + '%'}} /></div>}
        </Stat>
        <Stat label={t('Ops / sec')} value={num(o.ops_per_sec)} />
        <Stat label={t('Hit rate')} value={hitRate === null ? '—' : hitRate.toFixed(1) + ' %'}
          sub={t('{hits} hits · {misses} misses', {hits: num(o.keyspace_hits), misses: num(o.keyspace_misses)})} />
        <Stat label={t('Keys')} value={num(o.db_size)} sub={t('in this database')} />
        <Stat label={t('Role')} value={o.role || '—'} />
      </div>

      <div className="sp-bar ro-info-bar">
        <FilterInput className="ro-filter" label={t('Filter the fields')} placeholder={t('Filter the fields, e.g. memory')} value={query} onChange={setQuery} />
        <span className="sp-note">{q
          ? (fieldCount === 1 ? t('1 matching field') : t('{n} matching fields', {n: fieldCount}))
          : (fieldCount === 1 ? t('1 field') : t('{n} fields', {n: fieldCount}))}</span>
        {!q && (
          <div className="ro-actions">
            <button className="ghost" onClick={() => changeOpen(new Set(o.sections.map(s => s.name)))}>{t('Expand all')}</button>
            <button className="ghost" onClick={() => changeOpen(new Set())}>{t('Collapse all')}</button>
          </div>
        )}
      </div>

      {q && !shown.length && <div className="sp-empty">{t('No field matches “{query}”.', {query: query.trim()})}</div>}
      <div className="ro-sections">
        {shown.map(s => {
          const isOpen = !!q || open.has(s.name)
          return (
            <section key={s.name} className={'ro-sec' + (isOpen ? ' open' : '')}>
              <button type="button" className="ro-sec-head" aria-expanded={isOpen} onClick={() => toggle(s.name)} disabled={!!q}>
                <span className="ro-sec-name">{marked(s.name, q)}</span>
                <span className="ro-sec-count">{s.fields.length}</span>
                <IconChevronDown size={14} />
              </button>
              {isOpen && (s.fields.length
                ? (
                  <table className="ro-fields">
                    <tbody>{s.fields.map(f => (
                      <tr key={f.key}><th scope="row">{marked(f.key, q)}</th><td>{marked(f.value, q)}</td></tr>
                    ))}</tbody>
                  </table>
                )
                : <div className="sp-note ro-none">{t('Nothing in this section.')}</div>)}
            </section>
          )
        })}
      </div>
    </div>
  )
}

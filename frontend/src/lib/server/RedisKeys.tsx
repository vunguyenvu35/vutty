import {useCallback, useEffect, useMemo, useRef, useState} from 'react'
import {useBackend} from '../backend'
import type {TFn} from '../i18n'
import {useT} from '../i18n'
import {errMsg} from '../util'
import {useConfirm} from '../ui/Confirm'
import {useToast} from '../ui/Toast'
import {IconClose, IconDownload, IconMore, IconPlus, IconServer, IconUpload} from '../ui/Icons'
import {CtxMenu} from '../ui/CtxMenu'
import {Err, Loading, FilterInput, RefreshButton} from './shared'
import {age} from './KubernetesShared'
import {RedisKeyTree} from './RedisKeyTree'
import {AddKeyModal, ExportModal, ImportModal} from './RedisKeyActions'
import type {RedisKeyData, RedisKeyRow, RedisValue} from '../types'

/** keys for the tree's own background scan: the whole keyspace, independent of the table's filter and page, capped
 * so a pathologically large database cannot hang the tab. */
const TREE_SCAN_CAP = 5000

function ttlText(t: TFn, sec: number): string {
  return sec < 0 ? t('no expiry') : age(sec)
}

function sizeText(bytes: number): string {
  if (bytes < 0) return '—'
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB'
  return (bytes / 1024 / 1024).toFixed(1) + ' MB'
}

type SortKey = 'key' | 'type' | 'ttl' | 'size'
const sortValue = (r: RedisKeyRow, key: SortKey): string | number =>
  key === 'key' ? r.key : key === 'type' ? r.type : key === 'ttl' ? r.ttl_sec : r.size_bytes

/** The TTL line of the drawer: how long is left, a field to set a new one, and Remove expiry when there is one. */
function TTLControls({sid, redisKey, ttlSec, onChanged}: {sid: string; redisKey: string; ttlSec: number; onChanged(): void}) {
  const be = useBackend()
  const t = useT()
  const toast = useToast()
  const [seconds, setSeconds] = useState('')
  const [busy, setBusy] = useState(false)
  const setTTL = async () => {
    const n = Number(seconds)
    if (!n || n <= 0) return
    setBusy(true)
    try { await be.server.redisExpire(sid, redisKey, n); setSeconds(''); onChanged() } catch (e) { toast.error(errMsg(e)) } finally { setBusy(false) }
  }
  const removeTTL = async () => {
    setBusy(true)
    try { await be.server.redisPersist(sid, redisKey); onChanged() } catch (e) { toast.error(errMsg(e)) } finally { setBusy(false) }
  }
  return (
    <div className="sp-card sp-drawer-card">
      <h3>{t('Expiration')}</h3>
      <div className="sp-bar">
        <span className="sp-note">{t('TTL: {ttl}', {ttl: ttlText(t, ttlSec)})}</span>
        {ttlSec >= 0 && <button onClick={removeTTL} disabled={busy}>{t('Remove expiry')}</button>}
      </div>
      <div className="sp-bar">
        <input className="sp-ttl-input" type="number" min={1} aria-label={t('New TTL, in seconds')} value={seconds} onChange={e => setSeconds(e.target.value)} />
        <span className="sp-note">{t('seconds')}</span>
        <button onClick={setTTL} disabled={busy || !seconds}>{t('Set TTL')}</button>
      </div>
    </div>
  )
}

/** The whole-key Delete, asked for with a confirm dialog, same as a service or container stop. */
function DeleteKeyButton({sid, redisKey, onDeleted}: {sid: string; redisKey: string; onDeleted(): void}) {
  const be = useBackend()
  const t = useT()
  const confirm = useConfirm()
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const run = async () => {
    if (!(await confirm(t('Delete the key {key}? This cannot be undone.', {key: redisKey}), {confirmLabel: t('Delete'), danger: true}))) return
    setBusy(true)
    try { await be.server.redisDelete(sid, [redisKey]); onDeleted() } catch (e) { toast.error(errMsg(e)) } finally { setBusy(false) }
  }
  return <button className="danger" onClick={run} disabled={busy}>{t('Delete key')}</button>
}

/** A value that parses as JSON is shown pretty-printed, for readability; anything else is shown exactly as stored. */
function prettyIfJSON(v: string): string {
  try { return JSON.stringify(JSON.parse(v), null, 2) } catch { return v }
}

function StringEditor({sid, redisKey, value, onChanged}: {sid: string; redisKey: string; value: string; onChanged(): void}) {
  const be = useBackend()
  const t = useT()
  const toast = useToast()
  const display = useMemo(() => prettyIfJSON(value), [value])
  const [text, setText] = useState(display)
  const [busy, setBusy] = useState(false)
  useEffect(() => setText(display), [display])
  const save = async () => {
    setBusy(true)
    try { await be.server.redisSetString(sid, redisKey, text); onChanged() } catch (e) { toast.error(errMsg(e)) } finally { setBusy(false) }
  }
  return (
    <div className="sp-form">
      <textarea className="sp-pre sp-value-edit" rows={12} spellCheck={false} value={text} onChange={e => setText(e.target.value)} />
      <button onClick={save} disabled={busy || text === display}>{t('Save')}</button>
    </div>
  )
}

function AddRow({onAdd, fields}: {onAdd(values: string[]): Promise<void>; fields: {label: string; placeholder?: string; type?: string}[]}) {
  const t = useT()
  const [values, setValues] = useState(fields.map(() => ''))
  const [busy, setBusy] = useState(false)
  const ready = values.every(v => v !== '')
  const run = async () => {
    setBusy(true)
    try { await onAdd(values); setValues(fields.map(() => '')) } finally { setBusy(false) }
  }
  return (
    <div className="sp-bar">
      {fields.map((f, i) => (
        <input key={i} type={f.type ?? 'text'} aria-label={f.label} placeholder={f.placeholder ?? f.label} value={values[i]}
          onChange={e => setValues(v => v.map((x, j) => (j === i ? e.target.value : x)))} />
      ))}
      <button onClick={run} disabled={busy || !ready}>{t('Add')}</button>
    </div>
  )
}

/** One key's value: read, edited (string, hash, set, sorted set), deleted, and its TTL changed. A list or a stream is read only. */
function ValueDrawer({sid, redisKey, onClose, onChanged}: {sid: string; redisKey: string; onClose(): void; onChanged(): void}) {
  const be = useBackend()
  const t = useT()
  const toast = useToast()
  const confirm = useConfirm()
  const [value, setValue] = useState<RedisValue | null>(null)
  const [error, setError] = useState('')
  const reload = useCallback(() => {
    be.server.redisValue(sid, redisKey).then(setValue, e => setError(errMsg(e)))
  }, [be, sid, redisKey])
  useEffect(() => { setValue(null); setError(''); reload() }, [reload])

  const removeMember = async (kind: 'hash' | 'set' | 'zset', member: string) => {
    const label = kind === 'hash' ? t('Remove the field {member}?', {member}) : t('Remove the member {member}?', {member})
    if (!(await confirm(label, {confirmLabel: t('Remove'), danger: true}))) return
    try {
      if (kind === 'hash') await be.server.redisHashDel(sid, redisKey, member)
      else if (kind === 'set') await be.server.redisSetRem(sid, redisKey, member)
      else await be.server.redisZRem(sid, redisKey, member)
      reload()
    } catch (e) { toast.error(errMsg(e)) }
  }

  useEffect(() => {
    const h = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [onClose])

  return (
    <div className="sp-drawer-back" role="presentation" onMouseDown={e => e.target === e.currentTarget && onClose()}>
      <div className="sp-drawer" role="dialog" aria-modal="true" aria-label={t('Value of {key}', {key: redisKey})}>
        <div className="sp-drawer-head">
          {value && <span className="sp-pill">{value.type}</span>}
          <h2 title={redisKey}>{redisKey}</h2>
          <button className="ghost icon" aria-label={t('Close')} onClick={onClose}><IconClose size={16} /></button>
        </div>
        <Err error={error} />
        {!value && !error && <Loading kind="detail" what={t('Loading the value…')} />}
        {value && (
        <div className="sp-drawer-body">
          <div className="sp-bar">
            <DeleteKeyButton sid={sid} redisKey={redisKey} onDeleted={() => { onChanged(); onClose() }} />
          </div>
          <TTLControls sid={sid} redisKey={redisKey} ttlSec={value.ttl_sec} onChanged={() => { reload(); onChanged() }} />
          <div className="sp-card sp-drawer-card">
            <h3>{t('Value')}</h3>
            {value.truncated && <div className="sp-notice">{t('This value is larger than what is shown here.')}</div>}
            {value.type === 'string' && <StringEditor sid={sid} redisKey={redisKey} value={value.string ?? ''} onChanged={() => { reload(); onChanged() }} />}
            {value.type === 'hash' && (
              <>
                <table><tbody>{Object.entries(value.hash ?? {}).map(([k, v]) => (
                  <tr key={k}>
                    <td className="k8s-name">{k}</td>
                    <td><pre className="sp-pre-inline">{v}</pre></td>
                    <td className="sp-acts"><button onClick={() => removeMember('hash', k)}>{t('Remove')}</button></td>
                  </tr>))}</tbody></table>
                <AddRow fields={[{label: t('Field')}, {label: t('Value')}]} onAdd={async ([f, v]) => { try { await be.server.redisHashSet(sid, redisKey, f, v); reload(); onChanged() } catch (e) { toast.error(errMsg(e)) } }} />
              </>
            )}
            {value.type === 'list' && (
              <table><tbody>{(value.list ?? []).map((v, i) => <tr key={i}><td className="n">{i}</td><td><pre className="sp-pre-inline">{v}</pre></td></tr>)}</tbody></table>
            )}
            {value.type === 'set' && (
              <>
                <table><tbody>{(value.set ?? []).map((v, i) => (
                  <tr key={i}>
                    <td><pre className="sp-pre-inline">{v}</pre></td>
                    <td className="sp-acts"><button onClick={() => removeMember('set', v)}>{t('Remove')}</button></td>
                  </tr>))}</tbody></table>
                <AddRow fields={[{label: t('Member')}]} onAdd={async ([m]) => { try { await be.server.redisSetAdd(sid, redisKey, m); reload(); onChanged() } catch (e) { toast.error(errMsg(e)) } }} />
              </>
            )}
            {value.type === 'zset' && (
              <>
                <table><thead><tr><th>{t('Member')}</th><th className="n">{t('Score')}</th><th /></tr></thead>
                  <tbody>{(value.zset ?? []).map((m, i) => (
                    <tr key={i}>
                      <td><pre className="sp-pre-inline">{m.member}</pre></td>
                      <td className="n">{m.score}</td>
                      <td className="sp-acts"><button onClick={() => removeMember('zset', m.member)}>{t('Remove')}</button></td>
                    </tr>))}</tbody></table>
                <AddRow fields={[{label: t('Member')}, {label: t('Score'), type: 'number'}]} onAdd={async ([m, sc]) => { try { await be.server.redisZAdd(sid, redisKey, m, Number(sc)); reload(); onChanged() } catch (e) { toast.error(errMsg(e)) } }} />
              </>
            )}
            {value.type === 'stream' && (
              <table><thead><tr><th>{t('ID')}</th><th>{t('Fields')}</th></tr></thead>
                <tbody>{(value.stream ?? []).map(e => <tr key={e.id}><td>{e.id}</td><td><pre className="sp-pre-inline">{JSON.stringify(e.fields)}</pre></td></tr>)}</tbody></table>
            )}
          </div>
        </div>
        )}
      </div>
    </div>
  )
}

/** The Keys view of the Redis tab: a table like the Kubernetes Resources tab, paged with SCAN. Picking a row opens its value. */
export function RedisKeys({sid, onServerInfo}: {sid: string; onServerInfo?(): void}) {
  const be = useBackend()
  const t = useT()
  const toast = useToast()
  const [pattern, setPattern] = useState('')
  const [rows, setRows] = useState<RedisKeyRow[]>([])
  const [cursor, setCursor] = useState('')
  const [busy, setBusy] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState('')
  const [sort, setSort] = useState<{key: SortKey; dir: 1 | -1} | null>(null)
  const [openKey, setOpenKey] = useState('')
  const [treePrefix, setTreePrefix] = useState('')
  const [treeRows, setTreeRows] = useState<RedisKeyRow[]>([])
  const [treeLoading, setTreeLoading] = useState(true)
  const [treeTruncated, setTreeTruncated] = useState(false)
  const [treeTick, setTreeTick] = useState(0)
  const [menu, setMenu] = useState<{x: number; y: number} | null>(null)
  const [adding, setAdding] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [importing, setImporting] = useState<{path: string; entries: RedisKeyData[]} | null>(null)

  const load = useCallback((p: string) => {
    setBusy(true)
    setError('')
    be.server.redisKeys(sid, p, '', 200).then(l => { setRows(l.rows); setCursor(l.cursor) }, e => setError(errMsg(e))).finally(() => setBusy(false))
  }, [be, sid])

  // the pattern runs a new SCAN on the server: a keystroke waits a moment so it does not start one per character
  useEffect(() => {
    const id = window.setTimeout(() => load(pattern), pattern ? 300 : 0)
    return () => window.clearTimeout(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pattern])

  // the tree scans the whole keyspace in the background, independently of the table's own filter and page, so it can
  // show the full prefix structure; a keystroke in the filter box does not restart it
  useEffect(() => {
    let cancelled = false
    setTreeRows([])
    setTreeTruncated(false)
    setTreeLoading(true)
    ;(async () => {
      let cursor = '', all: RedisKeyRow[] = []
      for (;;) {
        const page = await be.server.redisKeys(sid, '', cursor, 1000)
        if (cancelled) return
        all = all.concat(page.rows)
        setTreeRows(all)
        cursor = page.cursor
        if (!cursor) break
        if (all.length >= TREE_SCAN_CAP) { setTreeTruncated(true); break }
      }
    })().catch(() => {}).finally(() => { if (!cancelled) setTreeLoading(false) })
    return () => { cancelled = true }
  }, [be, sid, treeTick])

  const refresh = () => { load(pattern); setTreeTick(n => n + 1) }

  const startImport = async () => {
    try {
      const path = await be.system.pickFile(t('Import keys'))
      if (!path) return
      const entries = await be.server.redisReadImportFile(path)
      if (!entries.length) { toast.error(t('That file holds no keys.')); return }
      setImporting({path, entries})
    } catch (e) { toast.error(errMsg(e)) }
  }

  const selectPrefix = (prefix: string) => { setTreePrefix(prefix); setPattern(prefix ? prefix + ':*' : '') }
  const onFilterChange = (p: string) => { setTreePrefix(''); setPattern(p) }

  const loadMore = useCallback(() => {
    if (!cursor || loadingMore) return
    setLoadingMore(true)
    be.server.redisKeys(sid, pattern, cursor, 200).then(l => { setRows(r => [...r, ...l.rows]); setCursor(l.cursor) }, e => setError(errMsg(e))).finally(() => setLoadingMore(false))
  }, [be, sid, pattern, cursor, loadingMore])

  // infinite scroll: the next page loads itself once the sentinel below the last row enters the table's own
  // scrolled viewport, so there is no "Load more" button to click
  const sentinelRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = sentinelRef.current
    if (!el || !cursor || typeof IntersectionObserver === 'undefined') return
    const scroller = el.closest('.sp-table-scroll')
    const obs = new IntersectionObserver(entries => { if (entries[0].isIntersecting) loadMore() }, {root: scroller, rootMargin: '200px'})
    obs.observe(el)
    return () => obs.disconnect()
  }, [cursor, loadMore])

  const sortBy = (key: SortKey) => setSort(s => (s?.key === key ? {key, dir: s.dir === 1 ? -1 : 1} : {key, dir: 1}))
  const th = (key: SortKey, label: string, cls?: string) => (
    <th className={cls} aria-sort={sort?.key === key ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}>
      <button className="sp-sort" title={t('Sort by {column}', {column: label})} onClick={() => sortBy(key)}>{label}{sort?.key === key && <span aria-hidden="true">{sort.dir === 1 ? ' ▲' : ' ▼'}</span>}</button>
    </th>
  )
  const sorted = sort
    ? [...rows].sort((a, b) => {
      const x = sortValue(a, sort.key), y = sortValue(b, sort.key)
      return sort.dir * (typeof x === 'string' && typeof y === 'string' ? x.localeCompare(y) : Number(x) - Number(y))
    })
    : rows

  return (
    <div className="sp-keys-layout">
      <RedisKeyTree rows={treeRows} loading={treeLoading} truncated={treeTruncated} selected={treePrefix} onSelectPrefix={selectPrefix} onOpenKey={setOpenKey} />
      <div className="sp-view fill">
        <div className="sp-bar rk-bar">
          <FilterInput className="rk-filter" label={t('Filter keys (pattern)')} placeholder={t('Filter keys, e.g. user:*')} value={pattern} onChange={onFilterChange} />
          <span className="sp-note">{t('{n} keys loaded', {n: rows.length})}</span>
          <div className="rk-actions">
            <button className="primary rk-add" onClick={() => setAdding(true)}><IconPlus size={13} />{t('Add key')}</button>
            <RefreshButton busy={busy} onReload={refresh} />
            <button className="icon ghost" aria-label={t('More actions')} title={t('More actions')} aria-haspopup="menu" aria-expanded={!!menu}
              onClick={e => { const r = e.currentTarget.getBoundingClientRect(); setMenu({x: r.right - 210, y: r.bottom + 4}) }}><IconMore size={16} /></button>
          </div>
        </div>
        <Err error={error} />
        {!rows.length && !busy && !error && <div className="sp-empty">{t('No keys match this pattern.')}</div>}
        {rows.length > 0 && (
          <div className="sp-table sp-table-scroll"><table>
            <thead><tr>{th('key', t('Key'))}{th('type', t('Type'))}{th('ttl', t('TTL'), 'n')}{th('size', t('Size'), 'n')}</tr></thead>
            <tbody>{sorted.map(r => (
              <tr key={r.key} className="sp-row-click" onClick={() => setOpenKey(r.key)}>
                <td className="k8s-name"><button className="sp-link m" onClick={e => { e.stopPropagation(); setOpenKey(r.key) }}>{r.key}</button></td>
                <td><span className="sp-pill">{r.type}</span></td>
                <td className="n">{ttlText(t, r.ttl_sec)}</td>
                <td className="n">{sizeText(r.size_bytes)}</td>
              </tr>))}</tbody>
          </table>
          {cursor && <div ref={sentinelRef} className="sp-note sp-tree-note" aria-hidden="true">{loadingMore ? t('Loading…') : ''}</div>}
          </div>
        )}
        {!cursor && rows.length > 0 && !busy && <div className="sp-note">{t('All {n} matching keys are loaded.', {n: rows.length})}</div>}
      </div>
      {openKey && <ValueDrawer sid={sid} redisKey={openKey} onClose={() => setOpenKey('')} onChanged={() => load(pattern)} />}
      {menu && <CtxMenu x={menu.x} y={menu.y} ariaLabel={t('More actions')} onClose={() => setMenu(null)} actions={[
        ...(onServerInfo ? [{key: 'info', label: t('Server info'), icon: <IconServer size={14} />, onSelect: onServerInfo}] : []),
        {key: 'export', label: t('Export keys…'), icon: <IconDownload size={14} />, separator: !!onServerInfo, onSelect: () => setExporting(true)},
        {key: 'import', label: t('Import keys…'), icon: <IconUpload size={14} />, onSelect: () => { void startImport() }},
      ]} />}
      {adding && <AddKeyModal sid={sid} prefix={treePrefix} onClose={() => setAdding(false)} onAdded={k => { setAdding(false); refresh(); setOpenKey(k) }} />}
      {exporting && <ExportModal sid={sid} pattern={pattern} onClose={() => setExporting(false)} />}
      {importing && <ImportModal sid={sid} path={importing.path} entries={importing.entries} onClose={() => setImporting(null)} onImported={refresh} />}
    </div>
  )
}

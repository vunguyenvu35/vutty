import {useCallback, useEffect, useMemo, useRef, useState} from 'react'
import {useBackend} from '../backend'
import type {TFn} from '../i18n'
import {useT} from '../i18n'
import {errMsg} from '../util'
import {useConfirm} from '../ui/Confirm'
import {useToast} from '../ui/Toast'
import {IconCheck, IconChevron, IconClose, IconCopy, IconDownload, IconEye, IconFolder, IconFolderPlus, IconSearch, IconTrash, IconMore, IconPlus, IconServer, IconUpload} from '../ui/Icons'
import {CtxMenu, type CtxMenuAction} from '../ui/CtxMenu'
import {Err, Loading, FilterInput, RefreshButton} from './shared'
import {age} from './KubernetesShared'
import {RedisKeyTree, TreePane, type TreeTarget} from './RedisKeyTree'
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
  const presets: [string, number][] = [['1m', 60], ['1h', 3600], ['1d', 86400]]
  return (
    <div className="sp-card sp-drawer-card rk-ttl-card">
      <h3>{t('Expiration')}</h3>
      <div className="rk-ttl-state">
        <span className={'rk-ttl-now' + (ttlSec >= 0 ? ' on' : '')}>
          <i className="rk-dot" aria-hidden="true" />
          {ttlSec >= 0 ? t('Expires in {ttl}', {ttl: ttlText(t, ttlSec)}) : t('Never expires')}
        </span>
        {ttlSec >= 0 && <button type="button" className="rk-btn" onClick={removeTTL} disabled={busy}>{t('Remove expiry')}</button>}
      </div>
      <form className="rk-ttl-set" onSubmit={e => { e.preventDefault(); void setTTL() }}>
        <label className="rk-input-unit">
          <input className="sp-ttl-input" type="number" min={1} inputMode="numeric" placeholder={ttlSec >= 0 ? t('New TTL') : t('Set a TTL')}
            aria-label={t('New TTL, in seconds')} value={seconds} onChange={e => setSeconds(e.target.value)} />
          <span aria-hidden="true">{t('seconds')}</span>
        </label>
        <div className="rk-presets" role="group" aria-label={t('Quick TTL')}>
          {presets.map(([label, n]) => (
            <button key={label} type="button" className={'rk-chip' + (seconds === String(n) ? ' on' : '')} onClick={() => setSeconds(String(n))}>{label}</button>
          ))}
        </div>
        <button type="submit" className="rk-btn rk-btn-accent" disabled={busy || !seconds}>{t('Set TTL')}</button>
      </form>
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
  const dirty = text !== display
  const mac = /Mac|iPhone|iPad/.test(navigator.platform)
  const save = async () => {
    if (!dirty || busy) return
    setBusy(true)
    try { await be.server.redisSetString(sid, redisKey, text); toast.info(t('Saved {key}.', {key: redisKey})); onChanged() } catch (e) { toast.error(errMsg(e)) } finally { setBusy(false) }
  }
  return (
    <div className={'rk-edit' + (dirty ? ' dirty' : '')}>
      <textarea className="sp-pre sp-value-edit" rows={12} spellCheck={false} value={text} aria-label={t('Value')}
        onChange={e => setText(e.target.value)}
        onKeyDown={e => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') { e.preventDefault(); void save() } }} />
      <div className="rk-edit-foot">
        <span className="rk-edit-state" role="status">
          {dirty ? <><i className="rk-dot" aria-hidden="true" />{t('Unsaved changes')}</> : t('Edit the value, then save with {keys}.', {keys: mac ? '⌘S' : 'Ctrl+S'})}
        </span>
        {dirty && <button type="button" className="ghost" onClick={() => setText(display)} disabled={busy}>{t('Revert')}</button>}
        <button type="button" className="primary rk-save" onClick={save} disabled={busy || !dirty}>
          <IconCheck size={13} />{busy ? t('Saving…') : t('Save')}
        </button>
      </div>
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
export const DRAWER_DEFAULT = 460
const DRAWER_MIN = 360
const DRAWER_KEY = 'vutty.redis.drawerWidth'
const drawerMax = () => Math.max(DRAWER_MIN, Math.round(window.innerWidth * 0.92))
const clampDrawer = (v: number) => Math.round(Math.max(DRAWER_MIN, Math.min(drawerMax(), v)))

/** The value panel's width: dragged from its left edge (wider to the left), remembered, reset by a double-click, and
 * moved with ←/→ (Shift for bigger steps) when the handle has focus. */
function useDrawerWidth() {
  const [width, setWidth] = useState(() => {
    try { const n = Number(localStorage.getItem(DRAWER_KEY)); return n > 0 ? clampDrawer(n) : DRAWER_DEFAULT } catch { return DRAWER_DEFAULT }
  })
  const [dragging, setDragging] = useState(false)
  const drag = useRef<{x: number; w: number} | null>(null)
  const commit = (w: number) => {
    const c = clampDrawer(w)
    setWidth(c)
    try { localStorage.setItem(DRAWER_KEY, String(c)) } catch { /* not remembered */ }
  }
  const at = (e: React.PointerEvent) => clampDrawer(drag.current!.w + (drag.current!.x - e.clientX))
  const end = (e: React.PointerEvent) => {
    if (!drag.current) return
    const w = at(e)
    drag.current = null
    commit(w)
    setTimeout(() => setDragging(false)) // after the click that ends a drag, so it does not close the panel
  }
  const handlers = {
    onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => { e.preventDefault(); e.currentTarget.setPointerCapture?.(e.pointerId); drag.current = {x: e.clientX, w: width}; setDragging(true) },
    onPointerMove: (e: React.PointerEvent) => { if (drag.current) setWidth(at(e)) },
    onPointerUp: end, onPointerCancel: end,
    onDoubleClick: () => commit(DRAWER_DEFAULT),
    onKeyDown: (e: React.KeyboardEvent) => {
      const step = e.shiftKey ? 80 : 20
      if (e.key === 'ArrowLeft') { e.preventDefault(); commit(width + step) }
      else if (e.key === 'ArrowRight') { e.preventDefault(); commit(width - step) }
      else if (e.key === 'Home') { e.preventDefault(); commit(DRAWER_DEFAULT) }
    },
  }
  return {width, dragging, handlers}
}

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

  const size = useDrawerWidth()

  return (
    <div className={'sp-drawer-back' + (size.dragging ? ' resizing' : '')} role="presentation" onMouseDown={e => e.target === e.currentTarget && !size.dragging && onClose()}>
      <div className="sp-drawer" role="dialog" aria-modal="true" aria-label={t('Value of {key}', {key: redisKey})} style={{width: size.width}}>
        <div role="separator" aria-orientation="vertical" aria-label={t('Resize the value panel')} tabIndex={0}
          aria-valuemin={DRAWER_MIN} aria-valuenow={size.width} className="sp-drawer-resizer" title={t('Drag to resize; double-click to reset')}
          {...size.handlers} />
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
/** a key or prefix as a SCAN pattern that matches it literally: the glob characters in it are escaped */
export const globLiteral = (s: string) => s.replace(/[\\*?[\]]/g, c => '\\' + c)

/** plain text, with none of SCAN's glob characters: searched as part of a key name (the server does the same) */
export const isPlainSearch = (p: string) => p !== '' && !/[*?[\]\\]/.test(p)
/** the SCAN pattern a filter stands for: plain text is looked for anywhere in a name */
export const searchPattern = (p: string) => (isPlainSearch(p) ? `*${p}*` : p)
/** a filtered search keeps asking the server for more on its own until it has this many matches or the keyspace ends */
const SEARCH_FILL = 50

type KeyMenu = {x: number; y: number; path: string; isKey: boolean; isFolder: boolean; tree?: {isOpen: boolean; toggle(): void}}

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
  const [addPrefix, setAddPrefix] = useState<string | null>(null)
  const [exportPattern, setExportPattern] = useState<string | null>(null)
  const [keyMenu, setKeyMenu] = useState<KeyMenu | null>(null)
  const confirm = useConfirm()
  const [importing, setImporting] = useState<{path: string; entries: RedisKeyData[]} | null>(null)

  // every new search bumps this, so a page still on its way for the filter before is dropped instead of mixed in
  const gen = useRef(0)
  const [stopped, setStopped] = useState(false)
  const load = useCallback((p: string) => {
    const mine = ++gen.current
    setBusy(true)
    setError('')
    setStopped(false)
    setRows([])
    setCursor('')
    be.server.redisKeys(sid, p, '', 200)
      .then(l => { if (mine === gen.current) { setRows(l.rows); setCursor(l.cursor) } }, e => { if (mine === gen.current) setError(errMsg(e)) })
      .finally(() => { if (mine === gen.current) setBusy(false) })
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

  const copy = (text: string) => be.system.writeClipboard(text).then(() => toast.info(t('Copied {text}.', {text})), e => toast.error(errMsg(e)))
  const deleteKey = async (key: string) => {
    if (!(await confirm(t('Delete the key {key}? This cannot be undone.', {key}), {confirmLabel: t('Delete'), danger: true}))) return
    try {
      await be.server.redisDelete(sid, [key])
      if (openKey === key) setOpenKey('')
      toast.info(t('Deleted the key {key}.', {key}))
      refresh()
    } catch (e) { toast.error(errMsg(e)) }
  }
  const keyMenuActions = (m: KeyMenu): CtxMenuAction[] => {
    const out: CtxMenuAction[] = []
    if (m.isKey) {
      out.push(
        {key: 'open', label: t('Open value'), icon: <IconEye size={14} />, onSelect: () => setOpenKey(m.path)},
        {key: 'copy-key', label: t('Copy key name'), icon: <IconCopy size={14} />, onSelect: () => { void copy(m.path) }},
        {key: 'export-key', label: t('Export this key…'), icon: <IconDownload size={14} />, onSelect: () => setExportPattern(globLiteral(m.path))},
      )
    }
    if (m.isFolder) {
      const first = out.length > 0
      if (m.tree) out.push({key: 'toggle', label: m.tree.isOpen ? t('Collapse') : t('Expand'), icon: <IconChevron size={14} />, separator: first, onSelect: m.tree.toggle})
      out.push(
        {key: 'show', label: t('Show the keys in {prefix}', {prefix: m.path}), icon: <IconSearch size={14} />, separator: first && !m.tree, onSelect: () => selectPrefix(m.path)},
        {key: 'add-here', label: t('Add a key here…'), icon: <IconFolderPlus size={14} />, onSelect: () => setAddPrefix(m.path)},
        {key: 'copy-prefix', label: t('Copy prefix'), icon: <IconCopy size={14} />, onSelect: () => { void copy(m.path + ':') }},
        {key: 'export-folder', label: t('Export this folder…'), icon: <IconFolder size={14} />, onSelect: () => setExportPattern(globLiteral(m.path) + ':*')},
      )
    }
    if (m.isKey) out.push({key: 'delete', label: t('Delete key…'), icon: <IconTrash size={14} />, danger: true, separator: true, onSelect: () => { void deleteKey(m.path) }})
    return out
  }
  const onTreeContext = (at: {x: number; y: number}, n: TreeTarget) =>
    setKeyMenu({...at, path: n.path, isKey: n.isKey, isFolder: n.isFolder, tree: n.isFolder ? {isOpen: n.isOpen, toggle: n.toggle} : undefined})

  const selectPrefix = (prefix: string) => { setTreePrefix(prefix); setPattern(prefix ? prefix + ':*' : '') }
  const onFilterChange = (p: string) => { setTreePrefix(''); setPattern(p) }

  const loadMore = useCallback(() => {
    if (!cursor || loadingMore) return
    const mine = gen.current
    setLoadingMore(true)
    be.server.redisKeys(sid, pattern, cursor, 200)
      .then(l => { if (mine === gen.current) { setRows(r => [...r, ...l.rows]); setCursor(l.cursor) } }, e => { if (mine === gen.current) setError(errMsg(e)) })
      .finally(() => setLoadingMore(false))
  }, [be, sid, pattern, cursor, loadingMore])

  // a filter can match few keys of a big keyspace, so a page may come back with nothing yet more to scan: keep going
  // on its own until there is a screenful or the keyspace ends, unless Stop was pressed
  const searching = !!pattern && !!cursor && !stopped && rows.length < SEARCH_FILL
  useEffect(() => {
    if (searching && !busy && !loadingMore && !error) loadMore()
  }, [searching, busy, loadingMore, error, loadMore])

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

  // one search box drives both: the table searches the server, the tree narrows to the same text; a folder picked in
  // the tree filters the table only, so the tree stays whole for browsing
  const treeQuery = treePrefix ? '' : pattern.replace(/[*?[\]\\]/g, '').trim()

  return (
    <div className="rk-keys">
      <div className="sp-bar rk-bar">
        <FilterInput className="rk-filter" label={t('Search keys')} placeholder={t('Search keys, or a pattern like user:*')} value={pattern} onChange={onFilterChange} />
        <span className="sp-note">{rows.length === 1 ? t('1 key loaded') : t('{n} keys loaded', {n: rows.length})}</span>
        <div className="rk-actions">
          <button className="primary rk-add" onClick={() => setAddPrefix(treePrefix)}><IconPlus size={13} />{t('Add key')}</button>
          <RefreshButton busy={busy} onReload={refresh} />
          <button className="icon ghost" aria-label={t('More actions')} title={t('More actions')} aria-haspopup="menu" aria-expanded={!!menu}
            onClick={e => { const r = e.currentTarget.getBoundingClientRect(); setMenu({x: r.right - 210, y: r.bottom + 4}) }}><IconMore size={16} /></button>
        </div>
      </div>
      <div className="sp-keys-layout">
        <TreePane>
          <RedisKeyTree rows={treeRows} loading={treeLoading} truncated={treeTruncated} selected={treePrefix} onSelectPrefix={selectPrefix} onOpenKey={setOpenKey}
            onContext={onTreeContext} menuFor={keyMenu?.path} query={treeQuery} />
        </TreePane>
        <div className="sp-view fill">
          <Err error={error} />
          {(busy || searching) && pattern && (
            <div className="rk-searching" role="status">
              <span className="rk-spin" aria-hidden="true" />
              <span>{rows.length
                ? t('Searching… {n} found so far', {n: rows.length})
                : isPlainSearch(pattern) ? t('Searching for keys holding “{text}”…', {text: pattern}) : t('Searching for {pattern}…', {pattern})}</span>
              {searching && <button type="button" className="rk-btn" onClick={() => setStopped(true)}>{t('Stop')}</button>}
            </div>
          )}
          {stopped && cursor && (
            <div className="rk-searching" role="status">
              <span>{t('Search stopped: there are keys it has not looked at yet.')}</span>
              <button type="button" className="rk-btn" onClick={() => setStopped(false)}>{t('Keep searching')}</button>
            </div>
          )}
          {!rows.length && !busy && !cursor && !error && <div className="sp-empty">{pattern ? t('No key matches “{pattern}”.', {pattern}) : t('This database has no keys.')}</div>}
          {rows.length > 0 && (
            <div className="sp-table sp-table-scroll"><table>
              <thead><tr>{th('key', t('Key'))}{th('type', t('Type'))}{th('ttl', t('TTL'), 'n')}{th('size', t('Size'), 'n')}</tr></thead>
              <tbody>{sorted.map(r => (
                <tr key={r.key} className={'sp-row-click' + (keyMenu?.path === r.key && !keyMenu.tree ? ' ctx' : '')} onClick={() => setOpenKey(r.key)}
                  onContextMenu={e => { e.preventDefault(); setKeyMenu({x: e.clientX, y: e.clientY, path: r.key, isKey: true, isFolder: false}) }}>
                  <td className="k8s-name"><button className="sp-link m" onClick={e => { e.stopPropagation(); setOpenKey(r.key) }}>{r.key}</button></td>
                  <td><span className="sp-pill">{r.type}</span></td>
                  <td className="n">{ttlText(t, r.ttl_sec)}</td>
                  <td className="n">{sizeText(r.size_bytes)}</td>
                </tr>))}</tbody>
            </table>
            {cursor && <div ref={sentinelRef} className="sp-note sp-tree-note" aria-hidden="true">{loadingMore ? t('Loading…') : ''}</div>}
            </div>
          )}
          {!cursor && rows.length > 0 && !busy && <div className="sp-note">{isPlainSearch(pattern)
            ? (rows.length === 1 ? t('The only key holding “{text}” is loaded.', {text: pattern}) : t('All {n} keys holding “{text}” are loaded.', {n: rows.length, text: pattern}))
            : (rows.length === 1 ? t('The only matching key is loaded.') : t('All {n} matching keys are loaded.', {n: rows.length}))}</div>}
        </div>
      </div>
      {openKey && <ValueDrawer sid={sid} redisKey={openKey} onClose={() => setOpenKey('')} onChanged={() => load(pattern)} />}
      {menu && <CtxMenu x={menu.x} y={menu.y} ariaLabel={t('More actions')} onClose={() => setMenu(null)} actions={[
        ...(onServerInfo ? [{key: 'info', label: t('Server info'), icon: <IconServer size={14} />, onSelect: onServerInfo}] : []),
        {key: 'export', label: t('Export keys…'), icon: <IconDownload size={14} />, separator: !!onServerInfo, onSelect: () => setExportPattern(searchPattern(pattern))},
        {key: 'import', label: t('Import keys…'), icon: <IconUpload size={14} />, onSelect: () => { void startImport() }},
      ]} />}
      {keyMenu && <CtxMenu x={keyMenu.x} y={keyMenu.y} ariaLabel={t('Actions for {name}', {name: keyMenu.path})} onClose={() => setKeyMenu(null)} actions={keyMenuActions(keyMenu)} />}
      {addPrefix !== null && <AddKeyModal sid={sid} prefix={addPrefix} onClose={() => setAddPrefix(null)} onAdded={k => { setAddPrefix(null); refresh(); setOpenKey(k) }} />}
      {exportPattern !== null && <ExportModal sid={sid} pattern={exportPattern} onClose={() => setExportPattern(null)} />}
      {importing && <ImportModal sid={sid} path={importing.path} entries={importing.entries} onClose={() => setImporting(null)} onImported={refresh} />}
    </div>
  )
}

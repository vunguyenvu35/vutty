import {useCallback, useEffect, useState} from 'react'
import {useBackend} from '../backend'
import type {TFn} from '../i18n'
import {useT} from '../i18n'
import {errMsg} from '../util'
import {useConfirm} from '../ui/Confirm'
import {useToast} from '../ui/Toast'
import {IconClose} from '../ui/Icons'
import {Err, Loading, Toolbar, FilterInput} from './shared'
import {age} from './KubernetesShared'
import type {RedisKeyRow, RedisValue} from '../types'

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
    <div className="sp-bar">
      <span className="sp-note">{t('TTL: {ttl}', {ttl: ttlText(t, ttlSec)})}</span>
      <input type="number" min={1} placeholder={t('seconds')} value={seconds} onChange={e => setSeconds(e.target.value)} />
      <button onClick={setTTL} disabled={busy || !seconds}>{t('Set TTL')}</button>
      {ttlSec >= 0 && <button onClick={removeTTL} disabled={busy}>{t('Remove expiry')}</button>}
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

function StringEditor({sid, redisKey, value, onChanged}: {sid: string; redisKey: string; value: string; onChanged(): void}) {
  const be = useBackend()
  const t = useT()
  const toast = useToast()
  const [text, setText] = useState(value)
  const [busy, setBusy] = useState(false)
  useEffect(() => setText(value), [value])
  const save = async () => {
    setBusy(true)
    try { await be.server.redisSetString(sid, redisKey, text); onChanged() } catch (e) { toast.error(errMsg(e)) } finally { setBusy(false) }
  }
  return (
    <div className="sp-form">
      <textarea className="sp-pre" rows={6} value={text} onChange={e => setText(e.target.value)} />
      <button onClick={save} disabled={busy || text === value}>{t('Save')}</button>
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
          <h2>{redisKey}</h2>
          <button className="ghost icon" aria-label={t('Close')} onClick={onClose}><IconClose size={16} /></button>
        </div>
        <Err error={error} />
        {!value && !error && <Loading kind="detail" what={t('Loading the value…')} />}
        {value && (
        <div className="sp-drawer-body">
          <div className="sp-bar">
            <span className="sp-pill">{value.type}</span>
            <DeleteKeyButton sid={sid} redisKey={redisKey} onDeleted={() => { onChanged(); onClose() }} />
          </div>
          <TTLControls sid={sid} redisKey={redisKey} ttlSec={value.ttl_sec} onChanged={() => { reload(); onChanged() }} />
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
        )}
      </div>
    </div>
  )
}

/** The Keys view of the Redis tab: a table like the Kubernetes Resources tab, paged with SCAN. Picking a row opens its value. */
export function RedisKeys({sid}: {sid: string}) {
  const be = useBackend()
  const t = useT()
  const [pattern, setPattern] = useState('')
  const [rows, setRows] = useState<RedisKeyRow[]>([])
  const [cursor, setCursor] = useState('')
  const [busy, setBusy] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState('')
  const [sort, setSort] = useState<{key: SortKey; dir: 1 | -1} | null>(null)
  const [openKey, setOpenKey] = useState('')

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

  const loadMore = () => {
    if (!cursor) return
    setLoadingMore(true)
    be.server.redisKeys(sid, pattern, cursor, 200).then(l => { setRows(r => [...r, ...l.rows]); setCursor(l.cursor) }, e => setError(errMsg(e))).finally(() => setLoadingMore(false))
  }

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
    <div className="sp-view fill">
      <Toolbar busy={busy} onReload={() => load(pattern)}>
        <FilterInput label={t('Filter keys (pattern)')} placeholder={t('e.g. user:*')} value={pattern} onChange={setPattern} />
        <span className="sp-note">{t('{n} keys loaded', {n: rows.length})}</span>
      </Toolbar>
      <Err error={error} />
      {!rows.length && !busy && !error && <div className="sp-empty">{t('No keys match this pattern.')}</div>}
      {rows.length > 0 && (
        <div className="sp-table k8s-wrap sp-table-scroll"><table>
          <thead><tr>{th('key', t('Key'))}{th('type', t('Type'))}{th('ttl', t('TTL'), 'n')}{th('size', t('Size'), 'n')}</tr></thead>
          <tbody>{sorted.map(r => (
            <tr key={r.key}>
              <td className="k8s-name"><button className="sp-link m" onClick={() => setOpenKey(r.key)}>{r.key}</button></td>
              <td><span className="sp-pill">{r.type}</span></td>
              <td className="n">{ttlText(t, r.ttl_sec)}</td>
              <td className="n">{sizeText(r.size_bytes)}</td>
            </tr>))}</tbody>
        </table></div>
      )}
      {cursor && <button onClick={loadMore} disabled={loadingMore}>{loadingMore ? t('Loading…') : t('Load more')}</button>}
      {openKey && <ValueDrawer sid={sid} redisKey={openKey} onClose={() => setOpenKey('')} onChanged={() => load(pattern)} />}
    </div>
  )
}

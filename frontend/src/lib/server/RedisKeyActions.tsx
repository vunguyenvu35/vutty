import {useMemo, useState} from 'react'
import {useBackend} from '../backend'
import type {TFn} from '../i18n'
import {useT} from '../i18n'
import {errMsg} from '../util'
import {useToast} from '../ui/Toast'
import {Modal, Field} from '../ui/Modal'
import {IconPlus, IconTrash} from '../ui/Icons'
import {Err} from './shared'
import type {RedisKeyData} from '../types'

type KeyType = 'string' | 'hash' | 'list' | 'set' | 'zset'
const TYPES: KeyType[] = ['string', 'hash', 'list', 'set', 'zset']

export const REDIS_EXPORT_FORMAT = 'vutty-redis-export'

function typeName(t: TFn, ty: string): string {
  switch (ty) {
    case 'string': return t('String')
    case 'hash': return t('Hash')
    case 'list': return t('List')
    case 'set': return t('Set')
    case 'zset': return t('Sorted set')
    default: return ty
  }
}

type Pair = {a: string; b: string}

/** The members of a hash, list, set or sorted set being added: one row each, a row added or removed at will. */
function MemberRows({type, rows, onChange}: {type: Exclude<KeyType, 'string'>; rows: Pair[]; onChange(rows: Pair[]): void}) {
  const t = useT()
  const two = type === 'hash' || type === 'zset'
  const aLabel = type === 'hash' ? t('Field') : type === 'list' ? t('Item') : t('Member')
  const bLabel = type === 'hash' ? t('Value') : t('Score')
  const set = (i: number, p: Partial<Pair>) => onChange(rows.map((r, j) => (j === i ? {...r, ...p} : r)))
  return (
    <div className="rk-group">
      <span>{type === 'hash' ? t('Fields') : type === 'list' ? t('Items') : t('Members')}</span>
      <div className="rk-rows">
        {rows.map((r, i) => (
          <div key={i} className={'rk-row' + (two ? (type === 'zset' ? ' score' : '') : ' one')}>
            <input className="mono" aria-label={`${aLabel} ${i + 1}`} placeholder={aLabel} value={r.a} onChange={e => set(i, {a: e.target.value})} />
            {two && <input className="mono" aria-label={`${bLabel} ${i + 1}`} placeholder={type === 'zset' ? '0' : bLabel}
              inputMode={type === 'zset' ? 'decimal' : undefined} value={r.b} onChange={e => set(i, {b: e.target.value})} />}
            <button type="button" className="icon ghost" aria-label={t('Remove row {n}', {n: i + 1})} title={t('Remove')}
              disabled={rows.length === 1} onClick={() => onChange(rows.filter((_, j) => j !== i))}><IconTrash size={13} /></button>
          </div>
        ))}
      </div>
      <button type="button" className="ghost rk-add-row" onClick={() => onChange([...rows, {a: '', b: ''}])}>
        <IconPlus size={12} />{type === 'hash' ? t('Add field') : type === 'list' ? t('Add item') : t('Add member')}
      </button>
    </div>
  )
}

/**
 * "Add key": a name, a type and its value, and an optional expiry, written in one go. A key that already exists is
 * refused by the backend rather than overwritten. A prefix chosen in the tree starts the name, since a new key usually
 * goes next to the ones being looked at.
 */
export function AddKeyModal({sid, prefix, onClose, onAdded}: {sid: string; prefix: string; onClose(): void; onAdded(key: string): void}) {
  const be = useBackend()
  const t = useT()
  const toast = useToast()
  const [key, setKey] = useState(prefix ? prefix + ':' : '')
  const [type, setType] = useState<KeyType>('string')
  const [str, setStr] = useState('')
  const [rows, setRows] = useState<Pair[]>([{a: '', b: ''}])
  const [ttl, setTtl] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const filled = rows.filter(r => r.a !== '')
  const badScore = type === 'zset' && filled.some(r => r.b.trim() !== '' && !Number.isFinite(Number(r.b)))
  const badTtl = ttl.trim() !== '' && !(Number.isInteger(Number(ttl)) && Number(ttl) > 0)
  const valid = key.trim() !== '' && (type === 'string' || filled.length > 0) && !badScore && !badTtl

  const submit = async (e?: React.FormEvent) => {
    e?.preventDefault()
    if (!valid || busy) return
    const name = key.trim()
    const data: RedisKeyData = {key: name, type, ttl_sec: ttl.trim() ? Number(ttl) : -1}
    if (type === 'string') data.string = str
    else if (type === 'hash') data.hash = Object.fromEntries(filled.map(r => [r.a, r.b]))
    else if (type === 'list') data.list = filled.map(r => r.a)
    else if (type === 'set') data.set = filled.map(r => r.a)
    else data.zset = filled.map(r => ({member: r.a, score: r.b.trim() ? Number(r.b) : 0}))
    setBusy(true)
    setError('')
    try {
      await be.server.redisAddKey(sid, data)
      toast.info(t('Added the key {key}.', {key: name}))
      onAdded(name)
    } catch (err) { setError(errMsg(err)) } finally { setBusy(false) }
  }

  const footer = (
    <>
      <button type="button" onClick={onClose}>{t('Cancel')}</button>
      <button type="submit" form="rk-add-form" className="primary" disabled={!valid || busy}>{busy ? t('Adding…') : t('Add key')}</button>
    </>
  )
  return (
    <Modal title={t('Add key')} onClose={onClose} footer={footer}>
      <form id="rk-add-form" className="rk-form" onSubmit={submit}>
        <Field label={t('Key name')}>
          <input className="mono" autoFocus value={key} onChange={e => setKey(e.target.value)} placeholder="user:42:profile" spellCheck={false} />
        </Field>
        <div className="rk-group">
          <span>{t('Type')}</span>
          <div className="segmented keep-case" role="radiogroup" aria-label={t('Type')}>
            {TYPES.map(ty => (
              <button key={ty} type="button" role="radio" aria-checked={type === ty} className={type === ty ? 'on' : ''} onClick={() => setType(ty)}>{typeName(t, ty)}</button>
            ))}
          </div>
        </div>
        {type === 'string'
          ? <Field label={t('Value')}><textarea className="mono" rows={7} value={str} onChange={e => setStr(e.target.value)} spellCheck={false} /></Field>
          : <MemberRows type={type} rows={rows} onChange={setRows} />}
        {badScore && <div className="rk-warn">{t('A score must be a number.')}</div>}
        <div className="rk-group">
          <span>{t('Expiry')}</span>
          <div className="rk-ttl-row">
            <input className="rk-ttl" type="number" min={1} aria-label={t('Expire after, in seconds')} placeholder={t('Never')} value={ttl} onChange={e => setTtl(e.target.value)} aria-invalid={badTtl || undefined} />
            <span className="rk-hint">{t('seconds — leave it empty to keep the key until it is deleted')}</span>
          </div>
        </div>
        <Err error={error} />
      </form>
    </Modal>
  )
}

/** "Export keys": every key matching the table's filter, or the whole database, saved as JSON that Import reads back. */
export function ExportModal({sid, pattern, onClose}: {sid: string; pattern: string; onClose(): void}) {
  const be = useBackend()
  const t = useT()
  const toast = useToast()
  const [scope, setScope] = useState<'filter' | 'all'>(pattern ? 'filter' : 'all')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const run = async () => {
    const p = scope === 'filter' ? pattern : ''
    setBusy(true)
    setError('')
    try {
      const res = await be.server.redisExport(sid, p)
      if (!res.entries.length) { setError(t('No keys to export.')); return }
      const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')
      const file = JSON.stringify({format: REDIS_EXPORT_FORMAT, version: 1, exported_at: new Date().toISOString(), pattern: p || '*', entries: res.entries}, null, 2)
      const path = await be.system.saveText(t('Export keys'), `redis-keys-${stamp}.json`, file)
      if (!path) return
      toast.info(t('Exported {n} keys to {path}.', {n: res.entries.length, path}))
      if (res.truncated) toast.info(t('More keys matched than one export holds: narrow the filter to export the rest.'))
      if (res.skipped) toast.info(t('{n} keys of a type an export cannot carry (a stream) were left out.', {n: res.skipped}))
      onClose()
    } catch (err) { setError(errMsg(err)) } finally { setBusy(false) }
  }

  const footer = (
    <>
      <button type="button" onClick={onClose}>{t('Cancel')}</button>
      <button type="button" className="primary" disabled={busy} onClick={run}>{busy ? t('Exporting…') : t('Export…')}</button>
    </>
  )
  return (
    <Modal title={t('Export keys')} onClose={onClose} footer={footer}>
      <div className="rk-form">
        <div className="rk-choices" role="radiogroup" aria-label={t('Keys to export')}>
          {pattern && (
            <label className={'rk-choice' + (scope === 'filter' ? ' on' : '')}>
              <input type="radio" name="rk-scope" checked={scope === 'filter'} onChange={() => setScope('filter')} />
              <span><b>{t('Keys matching the filter')}</b><small className="mono">{pattern}</small></span>
            </label>
          )}
          <label className={'rk-choice' + (scope === 'all' ? ' on' : '')}>
            <input type="radio" name="rk-scope" checked={scope === 'all'} onChange={() => setScope('all')} />
            <span><b>{t('Every key in this database')}</b><small>{t('the whole keyspace, whatever the filter')}</small></span>
          </label>
        </div>
        <p className="rk-hint">{t('Saved as one JSON file, with each key’s type, value and expiry, that Import keys reads back. At most 10,000 keys go in one file.')}</p>
        <Err error={error} />
      </div>
    </Modal>
  )
}

const PREVIEW = 8

/**
 * "Import keys": what the picked file holds (how many keys, of which types, the first few names) before anything is
 * written, and whether a key that already exists is replaced or left alone. This dialog is the confirmation.
 */
export function ImportModal({sid, path, entries, onClose, onImported}: {sid: string; path: string; entries: RedisKeyData[]; onClose(): void; onImported(): void}) {
  const be = useBackend()
  const t = useT()
  const toast = useToast()
  const [replace, setReplace] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [failures, setFailures] = useState<string[] | null>(null)

  const byType = useMemo(() => {
    const m = new Map<string, number>()
    for (const e of entries) m.set(e.type, (m.get(e.type) ?? 0) + 1)
    return [...m.entries()].sort((a, b) => b[1] - a[1])
  }, [entries])
  const fileName = path.split(/[\\/]/).pop() || path

  const run = async () => {
    setBusy(true)
    setError('')
    try {
      const res = await be.server.redisImport(sid, entries, replace)
      onImported()
      const summary = res.skipped
        ? t('Imported {imported} keys; {skipped} already there were left alone.', {imported: res.imported, skipped: res.skipped})
        : t('Imported {n} keys.', {n: res.imported})
      if (res.failed) { setFailures(res.errors); setError(summary + ' ' + t('{n} could not be written:', {n: res.failed})); return }
      toast.info(summary)
      onClose()
    } catch (err) { setError(errMsg(err)) } finally { setBusy(false) }
  }

  const footer = failures
    ? <button type="button" className="primary" onClick={onClose}>{t('Close')}</button>
    : (
      <>
        <button type="button" onClick={onClose}>{t('Cancel')}</button>
        <button type="button" className={replace ? 'danger-solid' : 'primary'} disabled={busy} onClick={run}>
          {busy ? t('Importing…') : t('Import {n} keys', {n: entries.length})}
        </button>
      </>
    )
  return (
    <Modal title={t('Import keys')} onClose={onClose} footer={footer}>
      <div className="rk-form">
        <div className="rk-file">
          <b className="mono" title={path}>{fileName}</b>
          <span className="rk-hint">{t('{n} keys', {n: entries.length})}</span>
        </div>
        <div className="rk-summary">
          {byType.map(([ty, n]) => <span key={ty} className="sp-pill">{typeName(t, ty)} · {n}</span>)}
        </div>
        <ul className="rk-preview" aria-label={t('Keys in the file')}>
          {entries.slice(0, PREVIEW).map(e => (
            <li key={e.key}><span className="k">{e.key}</span><span className="rk-hint">{typeName(t, e.type)}</span></li>
          ))}
          {entries.length > PREVIEW && <li className="rk-more">{t('and {n} more', {n: entries.length - PREVIEW})}</li>}
        </ul>
        <label className="sp-check">
          <input type="checkbox" checked={replace} disabled={!!failures} onChange={e => setReplace(e.target.checked)} />
          {t('Replace keys that already exist')}
        </label>
        <p className={replace ? 'rk-warn' : 'rk-hint'}>
          {replace
            ? t('A key already in this database is deleted and written again from the file. This cannot be undone.')
            : t('A key already in this database is left as it is; only new keys are written.')}
        </p>
        <Err error={error} />
        {failures && failures.length > 0 && <ul className="rk-preview rk-errors">{failures.map((f, i) => <li key={i}>{f}</li>)}</ul>}
      </div>
    </Modal>
  )
}

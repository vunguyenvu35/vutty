import {useEffect, useState} from 'react'
import {useBackend} from '../backend'
import {useT, useTn} from '../i18n'
import {Modal, Section} from '../ui/Modal'
import {Select} from '../ui/Select'
import {useConfirm} from '../ui/Confirm'
import {useToast} from '../ui/Toast'
import {IconCopy, IconPlus, IconTrash, IconWarn} from '../ui/Icons'
import {errMsg} from '../util'
import {formatBytes, formatDate} from './format'
import type {RemoteEntry, S3BucketInfo, S3ObjectInfo, S3Version} from '../types'

/** What the S3 menu items of the file screen open. */
export type S3Dialog = {k: 'share' | 'props' | 'versions'; entry: RemoteEntry} | {k: 'bucket'; path: string}

const EXPIRY = [3600, 6 * 3600, 24 * 3600, 3 * 24 * 3600, 7 * 24 * 3600]
const expiryLabel = (tn: ReturnType<typeof useTn>, s: number) => (s < 24 * 3600 ? tn(s / 3600, '{n} hour', '{n} hours') : tn(s / 86400, '{n} day', '{n} days'))

/** Makes a link that downloads one object with no key, for a chosen time. */
function ShareDialog({sid, entry, onClose}: {sid: string; entry: RemoteEntry; onClose(): void}) {
  const be = useBackend()
  const t = useT()
  const tn = useTn()
  const toast = useToast()
  const [secs, setSecs] = useState(String(24 * 3600))
  const [url, setUrl] = useState('')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const make = async () => {
    setErr('')
    setBusy(true)
    try { setUrl(await be.sftp.s3Presign(sid, entry.path, Number(secs))) } catch (e) { setErr(errMsg(e)) } finally { setBusy(false) }
  }
  const copy = async () => { await be.system.writeClipboard(url); toast.info(t('Link copied')) }
  return (
    <Modal title={t('Share link to {name}', {name: entry.name})} onClose={onClose}
      footer={<><button onClick={onClose}>{t('Close')}</button><button className="primary" disabled={busy} onClick={() => void make()}>{url ? t('Make another link') : t('Make link')}</button></>}>
      <div className="notice">{t('Anyone who has the link can download this file until it expires, without any key. It cannot be taken back before then, short of changing the keys of the storage.')}</div>
      <Select label={t('Valid for')} value={secs} onChange={setSecs} options={EXPIRY.map(s => ({value: String(s), label: expiryLabel(tn, s)}))} />
      {url && (
        <div className="s3-link">
          <input aria-label={t('Share link')} className="mono" readOnly value={url} onFocus={e => e.currentTarget.select()} />
          <button onClick={() => void copy()}><IconCopy size={14} /> {t('Copy')}</button>
        </div>
      )}
      {err && <div className="error" role="alert">{err}</div>}
    </Modal>
  )
}

type Pair = {k: string; v: string}
const toPairs = (m: Record<string, string>): Pair[] => Object.entries(m).map(([k, v]) => ({k, v}))
const toMap = (ps: Pair[]) => Object.fromEntries(ps.filter(p => p.k.trim()).map(p => [p.k.trim(), p.v]))

function PairsEditor({label, pairs, onChange, readOnly, keyHint}: {label: string; pairs: Pair[]; onChange(p: Pair[]): void; readOnly: boolean; keyHint: string}) {
  const t = useT()
  return (
    <div className="s3-pairs" role="group" aria-label={label}>
      {pairs.map((p, i) => (
        <div className="row" key={i}>
          <input aria-label={t('{what} name', {what: label})} placeholder={keyHint} value={p.k} disabled={readOnly} onChange={e => onChange(pairs.map((x, j) => (j === i ? {...x, k: e.target.value} : x)))} />
          <input aria-label={t('{what} value', {what: label})} placeholder={t('Value')} value={p.v} disabled={readOnly} onChange={e => onChange(pairs.map((x, j) => (j === i ? {...x, v: e.target.value} : x)))} />
          {!readOnly && <button className="icon ghost danger" aria-label={t('Remove {name}', {name: p.k || t('row')})} onClick={() => onChange(pairs.filter((_, j) => j !== i))}><IconTrash size={14} /></button>}
        </div>
      ))}
      {!readOnly && <button className="ghost" onClick={() => onChange([...pairs, {k: '', v: ''}])}><IconPlus size={13} /> {t('Add')}</button>}
      {pairs.length === 0 && readOnly && <div className="muted">{t('None')}</div>}
    </div>
  )
}

/** The headers, own metadata and tags of an object; they can be changed unless the storage is read-only. */
function PropertiesDialog({sid, entry, readOnly, onClose}: {sid: string; entry: RemoteEntry; readOnly: boolean; onClose(): void}) {
  const be = useBackend()
  const t = useT()
  const toast = useToast()
  const [info, setInfo] = useState<S3ObjectInfo | null>(null)
  const [ctype, setCtype] = useState('')
  const [cache, setCache] = useState('')
  const [meta, setMeta] = useState<Pair[]>([])
  const [tags, setTags] = useState<Pair[]>([])
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    be.sftp.s3ObjectInfo(sid, entry.path).then(i => {
      setInfo(i); setCtype(i.content_type); setCache(i.cache_control); setMeta(toPairs(i.metadata)); setTags(toPairs(i.tags))
    }, e => setErr(errMsg(e)))
  }, [be, sid, entry.path])
  const save = async () => {
    setErr('')
    setBusy(true)
    try {
      await be.sftp.s3SetObjectInfo(sid, entry.path, {content_type: ctype.trim(), cache_control: cache.trim(), metadata: toMap(meta), tags: toMap(tags)})
      toast.info(t('Saved the properties of {name}', {name: entry.name}))
      onClose()
    } catch (e) { setErr(errMsg(e)); setBusy(false) }
  }
  return (
    <Modal title={t('Properties of {name}', {name: entry.name})} onClose={onClose} wide
      footer={<><button onClick={onClose}>{readOnly ? t('Close') : t('Cancel')}</button>{!readOnly && <button className="primary" disabled={busy || !info} onClick={() => void save()}>{t('Save')}</button>}</>}>
      {!info && !err && <div className="muted">{t('Loading…')}</div>}
      {info && (
        <>
          <Section>
            <dl className="s3-facts">
              <dt>{t('Path')}</dt><dd className="mono">{info.path}</dd>
              <dt>{t('Size')}</dt><dd>{formatBytes(info.size)}</dd>
              <dt>{t('Date Modified')}</dt><dd>{formatDate(info.mod_time)}</dd>
              <dt>{t('Storage class')}</dt><dd>{info.class}</dd>
              <dt>ETag</dt><dd className="mono">{info.etag}</dd>
              {info.version_id && <><dt>{t('Version')}</dt><dd className="mono">{info.version_id}</dd></>}
            </dl>
          </Section>
          <Section title={t('Headers')}>
            <label>Content-Type<input value={ctype} disabled={readOnly} onChange={e => setCtype(e.target.value)} placeholder="application/octet-stream" /></label>
            <label>Cache-Control<input value={cache} disabled={readOnly} onChange={e => setCache(e.target.value)} placeholder="max-age=3600" /></label>
          </Section>
          <Section title={t('Metadata')}><PairsEditor label={t('Metadata')} pairs={meta} onChange={setMeta} readOnly={readOnly} keyHint="owner" /></Section>
          <Section title={t('Tags')}><PairsEditor label={t('Tags')} pairs={tags} onChange={setTags} readOnly={readOnly} keyHint="team" /></Section>
          {!readOnly && <div className="muted">{t('Saving copies the object onto itself with the new headers: its content stays the same, its date changes.')}</div>}
        </>
      )}
      {err && <div className="error" role="alert">{err}</div>}
    </Modal>
  )
}

/** The versions of an object, in a bucket that keeps them: an older one can be made current again, or deleted for good. */
function VersionsDialog({sid, entry, readOnly, onClose, onChanged}: {sid: string; entry: RemoteEntry; readOnly: boolean; onClose(): void; onChanged(): void}) {
  const be = useBackend()
  const t = useT()
  const confirm = useConfirm()
  const toast = useToast()
  const [list, setList] = useState<S3Version[] | null>(null)
  const [err, setErr] = useState('')
  const load = () => be.sftp.s3Versions(sid, entry.path).then(setList, e => setErr(errMsg(e)))
  useEffect(() => { void load() }, [be, sid, entry.path]) // eslint-disable-line react-hooks/exhaustive-deps
  const restore = async (v: S3Version) => {
    if (!(await confirm(t('Make the version of {date} the current one? The newer versions are kept.', {date: formatDate(v.mod_time)}), {confirmLabel: t('Restore')}))) return
    try { await be.sftp.s3RestoreVersion(sid, entry.path, v.version_id); toast.info(t('Version restored')); onChanged(); await load() } catch (e) { setErr(errMsg(e)) }
  }
  const remove = async (v: S3Version) => {
    const q = v.delete_marker ? t('Remove this delete marker? The file comes back as it was before it was deleted.') : t('Delete the version of {date} for good? This cannot be undone.', {date: formatDate(v.mod_time)})
    if (!(await confirm(q, {confirmLabel: t('Delete'), danger: true}))) return
    try { await be.sftp.s3DeleteVersion(sid, entry.path, v.version_id); onChanged(); await load() } catch (e) { setErr(errMsg(e)) }
  }
  return (
    <Modal title={t('Versions of {name}', {name: entry.name})} onClose={onClose} wide footer={<button onClick={onClose}>{t('Close')}</button>}>
      {!list && !err && <div className="muted">{t('Loading…')}</div>}
      {list && list.length <= 1 && <div className="notice">{t('This file has no older versions. Turn on versioning for the bucket to keep one each time it is replaced or deleted.')}</div>}
      {list && list.length > 0 && (
        <table className="s3-versions" aria-label={t('Versions')}>
          <thead><tr><th>{t('Date Modified')}</th><th>{t('Size')}</th><th>{t('Version')}</th><th /></tr></thead>
          <tbody>
            {list.map(v => (
              <tr key={v.version_id}>
                <td>{formatDate(v.mod_time)} {v.is_latest && <span className="sp-pill ok">{t('current')}</span>} {v.delete_marker && <span className="sp-pill bad">{t('deleted')}</span>}</td>
                <td>{v.delete_marker ? '--' : formatBytes(v.size)}</td>
                <td className="mono muted">{v.version_id.slice(0, 12)}</td>
                <td className="row">
                  {!readOnly && !v.is_latest && !v.delete_marker && <button onClick={() => void restore(v)}>{t('Restore')}</button>}
                  {!readOnly && <button className="icon ghost danger" aria-label={t('Delete version {id}', {id: v.version_id})} onClick={() => void remove(v)}><IconTrash size={14} /></button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {err && <div className="error" role="alert">{err}</div>}
    </Modal>
  )
}

/** Where a bucket is, whether it keeps versions, and its access policy, lifecycle and CORS rules (read only, as JSON or XML). */
function BucketDialog({sid, path, readOnly, onClose}: {sid: string; path: string; readOnly: boolean; onClose(): void}) {
  const be = useBackend()
  const t = useT()
  const confirm = useConfirm()
  const [info, setInfo] = useState<S3BucketInfo | null>(null)
  const [err, setErr] = useState('')
  const load = () => be.sftp.s3BucketInfo(sid, path).then(setInfo, e => setErr(errMsg(e)))
  useEffect(() => { void load() }, [be, sid, path]) // eslint-disable-line react-hooks/exhaustive-deps
  const toggle = async () => {
    if (!info) return
    const on = info.versioning !== 'Enabled'
    const q = on ? t('Keep every version of the files of {name}? Each replaced or deleted file then stays as an older version, which takes space until it is deleted.', {name: info.name})
      : t('Suspend versioning on {name}? The versions kept so far stay; new changes no longer make versions.', {name: info.name})
    if (!(await confirm(q, {confirmLabel: on ? t('Turn on') : t('Suspend'), danger: !on}))) return
    try { await be.sftp.s3SetVersioning(sid, path, on); await load() } catch (e) { setErr(errMsg(e)) }
  }
  const rules: Array<[string, string]> = info ? [[t('Access policy'), info.policy], [t('Lifecycle rules'), info.lifecycle], ['CORS', info.cors]] : []
  return (
    <Modal title={info ? t('Bucket {name}', {name: info.name}) : t('Bucket')} onClose={onClose} wide footer={<button onClick={onClose}>{t('Close')}</button>}>
      {!info && !err && <div className="muted">{t('Loading…')}</div>}
      {info && (
        <>
          {info.public && <div className="banner" role="alert"><IconWarn size={14} /> {t('The policy of this bucket lets anyone on the internet reach its files.')}</div>}
          <Section>
            <dl className="s3-facts">
              <dt>{t('Region')}</dt><dd>{info.region || t('default')}</dd>
              <dt>{t('Versioning')}</dt>
              <dd>
                {info.versioning === 'Enabled' ? t('On') : info.versioning === 'Suspended' ? t('Suspended') : t('Off')}
                {!readOnly && <> <button onClick={() => void toggle()}>{info.versioning === 'Enabled' ? t('Suspend') : t('Turn on')}</button></>}
              </dd>
            </dl>
          </Section>
          {rules.map(([title, text]) => (
            <Section key={title} title={title}>
              {text ? <pre className="s3-rules mono">{text}</pre> : <div className="muted">{t('None, or the key may not read it.')}</div>}
            </Section>
          ))}
        </>
      )}
      {err && <div className="error" role="alert">{err}</div>}
    </Modal>
  )
}

/** Shows the S3 dialog that a menu item asked for. */
export function S3Dialogs({sid, dialog, readOnly, onClose, onChanged}: {sid: string; dialog: S3Dialog | null; readOnly: boolean; onClose(): void; onChanged(): void}) {
  if (!dialog || !sid) return null
  switch (dialog.k) {
    case 'share': return <ShareDialog sid={sid} entry={dialog.entry} onClose={onClose} />
    case 'props': return <PropertiesDialog sid={sid} entry={dialog.entry} readOnly={readOnly} onClose={onClose} />
    case 'versions': return <VersionsDialog sid={sid} entry={dialog.entry} readOnly={readOnly} onClose={onClose} onChanged={onChanged} />
    case 'bucket': return <BucketDialog sid={sid} path={dialog.path} readOnly={readOnly} onClose={onClose} />
  }
}

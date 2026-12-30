import {useCallback, useEffect, useState} from 'react'
import {useBackend} from '../backend'
import {useT, type TFn} from '../i18n'
import type {EnvUsage} from '../types'
import {useConfirm} from '../ui/Confirm'
import {IconCheck, IconClose, IconEdit, IconTrash} from '../ui/Icons'
import {useToast} from '../ui/Toast'
import {errMsg, normalizeEnv, validEnvName} from '../util'

/** "3 hosts, 1 cluster": what is in an environment */
function usedBy(u: EnvUsage, t: TFn): string {
  const parts: string[] = []
  if (u.hosts) parts.push(u.hosts === 1 ? t('1 host') : t('{n} hosts', {n: u.hosts}))
  if (u.clusters) parts.push(u.clusters === 1 ? t('1 cluster') : t('{n} clusters', {n: u.clusters}))
  if (u.redis) parts.push(u.redis === 1 ? t('1 Redis connection') : t('{n} Redis connections', {n: u.redis}))
  if (u.s3) parts.push(u.s3 === 1 ? t('1 S3 storage') : t('{n} S3 storages', {n: u.s3}))
  return parts.join(', ')
}

const total = (u: EnvUsage) => u.hosts + u.clusters + u.redis + u.s3

/**
 * The custom environments (uat, qa…) in use, with what is in each. Renaming moves everything to the new name (an existing
 * one merges); removing takes the environment off those records. dev, staging and prod are built in and not listed.
 */
export function EnvironmentsSettings() {
  const be = useBackend()
  const t = useT()
  const toast = useToast()
  const confirm = useConfirm()
  const [list, setList] = useState<EnvUsage[] | null>(null)
  const [editing, setEditing] = useState('')
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try { setList(await be.hosts.environments()) } catch (e) { toast.error(errMsg(e)); setList([]) }
  }, [be, toast])
  useEffect(() => { void load() }, [load])

  const run = async (from: string, to: string, done: string) => {
    setBusy(true)
    try {
      await be.hosts.renameEnv(from, to)
      toast.info(done)
      setEditing('')
      await load()
    } catch (e) { toast.error(errMsg(e)) } finally { setBusy(false) }
  }

  const rename = async (u: EnvUsage) => {
    const to = normalizeEnv(draft)
    if (!to || to === u.name) { setEditing(''); return }
    if (to === 'prod' && !await confirm(t('Move everything in {name} to prod? Those records get the production safeguards.', {name: u.name}), {confirmLabel: t('Move to prod')})) return
    if (list?.some(x => x.name === to) && !await confirm(t('{to} already exists. Merge {name} into it?', {to, name: u.name}), {confirmLabel: t('Merge')})) return
    await run(u.name, to, t('Renamed {name} to {to}', {name: u.name, to}))
  }

  const remove = async (u: EnvUsage) => {
    if (!await confirm(t('Remove the environment {name}? {what} will have no environment. They are not deleted.', {name: u.name, what: usedBy(u, t)}), {confirmLabel: t('Remove'), danger: true})) return
    await run(u.name, '', t('Removed {name}', {name: u.name}))
  }

  const typed = normalizeEnv(draft)
  const bad = !validEnvName(typed)
  return (
    <section className="card-section env-settings">
      <h4>{t('Custom environments')}</h4>
      <p className="muted">{t('The environment names you typed yourself, with what is in each. dev, staging and prod are built in. A name you type in a host or connection form shows up here; one that nothing uses any more goes away.')}</p>
      {list === null ? <div className="muted">{t('Loading…')}</div>
        : list.length === 0 ? <div className="muted">{t('No custom environments yet. Choose Custom… under Environment in a host or connection to make one.')}</div>
        : list.map(u => (
          <div className="setting-row" key={u.name}>
            {editing === u.name ? (
              <div className="env-rename">
                <input aria-label={t('New name for {name}', {name: u.name})} value={draft} autoFocus spellCheck={false} autoComplete="off" maxLength={32}
                  aria-invalid={bad || undefined} onChange={e => setDraft(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter' && !bad) void rename(u); if (e.key === 'Escape') { e.stopPropagation(); setEditing('') } }} />
                {bad && <div className="field-error">{t('Use up to 32 letters, digits, dots, dashes or underscores, starting with a letter or digit.')}</div>}
              </div>
            ) : (
              <div>
                <b><i className="env-pip-inline env-custom">{u.name}</i></b>
                <div className="muted">{usedBy(u, t)}</div>
              </div>
            )}
            <div className="env-actions">
              {editing === u.name ? (
                <>
                  <button className="primary" disabled={busy || bad || !typed} onClick={() => void rename(u)}><IconCheck size={14} /> {t('Save')}</button>
                  <button disabled={busy} onClick={() => setEditing('')}><IconClose size={14} /> {t('Cancel')}</button>
                </>
              ) : (
                <>
                  <button disabled={busy} onClick={() => { setEditing(u.name); setDraft(u.name) }} aria-label={t('Rename {name}', {name: u.name})}><IconEdit size={14} /> {t('Rename')}</button>
                  <button className="danger" disabled={busy || total(u) === 0} onClick={() => void remove(u)} aria-label={t('Remove {name}', {name: u.name})}><IconTrash size={14} /> {t('Remove')}</button>
                </>
              )}
            </div>
          </div>
        ))}
    </section>
  )
}

import {useEffect, useRef, useState} from 'react'
import {useT} from '../i18n'

/**
 * Drafts of the "new …" and "edit …" forms (host, Redis connection, cluster, storage, snippet, port forwarding): what was
 * typed in a form that was closed without saving (another page opened, Escape pressed) is given back when the same form is
 * opened again (for an edit form: of the same record), so nothing has to be typed twice. Drafts live in memory only, never on disk, and are dropped after DRAFT_TTL_MS, when the
 * vault locks, when the form is saved, or when "Discard draft" is pressed. Secrets (passwords, secret keys, kubeconfig text)
 * are never put in a draft: each form leaves them out of what it keeps.
 */
export const DRAFT_TTL_MS = 8 * 60 * 60 * 1000

type Entry = {value: unknown; at: number}
const drafts = new Map<string, Entry>()

export function readDraft<T>(key: string): {value: T; at: number} | undefined {
  const e = drafts.get(key)
  if (!e) return undefined
  if (Date.now() - e.at > DRAFT_TTL_MS) { drafts.delete(key); return undefined }
  return e as {value: T; at: number}
}
export function writeDraft(key: string, value: unknown) { drafts.set(key, {value, at: Date.now()}) }
export function clearDraft(key: string) { drafts.delete(key) }
/** Forgets every draft: the vault locked. */
export function clearAllDrafts() { drafts.clear() }

export interface Draft<T> {
  key: string | null
  /** what was kept the last time this form was closed, if anything */
  saved?: T
  /** when it was kept */
  at: number
  /** the form was saved: forget the draft and keep nothing more */
  finish(): void
  baseline: {current: string | null}
  finished: {current: boolean}
}

/** The draft of a form: `key` names the form ("redis:new", "redis:edit:<id>"); null turns drafts off (a form filled in from somewhere else). */
export function useDraft<T>(key: string | null): Draft<T> {
  const [saved] = useState(() => (key ? readDraft<T>(key) : undefined))
  const baseline = useRef<string | null>(null)
  const finished = useRef(false)
  return {
    key, saved: saved?.value, at: saved?.at ?? 0, baseline, finished,
    finish: () => { finished.current = true; if (key) clearDraft(key) },
  }
}

/**
 * Keeps `value` (the fields of the form, secrets left out) as the draft while it is typed. A form that is still as it opened
 * keeps no draft; one that was given back a draft keeps it until it is saved or discarded. Returns whether the form holds
 * changes that are not saved (it differs from how it opened, or it was given back a draft), for the panel to say so.
 */
export function useKeepDraft<T>(d: Draft<T>, value: T): boolean {
  const json = JSON.stringify(value)
  const restored = d.saved !== undefined
  const opened = useRef<string | null>(null)
  if (opened.current === null) opened.current = json
  useEffect(() => {
    if (!d.key || d.finished.current) return
    if (d.baseline.current === null) { d.baseline.current = restored ? '' : json; return }
    if (json === d.baseline.current) clearDraft(d.key)
    else writeDraft(d.key, JSON.parse(json))
  }, [d.key, d.baseline, d.finished, json, restored])
  return restored || json !== opened.current
}

/** A key that changes to start a form over (after "Discard draft"): give it to the inner form as its React key. */
export function useRemount(): [number, () => void] {
  const [gen, setGen] = useState(0)
  return [gen, () => setGen(g => g + 1)]
}

/** Says that the form holds a draft that was given back, and lets it be thrown away. */
export function DraftNotice({at, secrets, onDiscard}: {at: number; /** the form has passwords or keys, which are not kept */ secrets?: boolean; onDiscard(): void}) {
  const t = useT()
  const time = new Date(at).toLocaleTimeString([], {hour: '2-digit', minute: '2-digit'})
  return (
    <div className="notice draft-notice" role="status">
      <span>{t('Restored the unsaved draft from {time}.', {time})}{secrets ? ' ' + t('Passwords and keys are not kept in a draft: type them again.') : ''}</span>
      <button type="button" className="link" onClick={onDiscard}>{t('Discard draft')}</button>
    </div>
  )
}

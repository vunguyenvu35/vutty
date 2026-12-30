import {useEffect, useState} from 'react'
import {useBackend} from '../backend'
import {useT} from '../i18n'
import type {Env} from '../types'
import {BUILTIN_ENVS, customEnvs, normalizeEnv, validEnvName} from '../util'
import {Select} from './Select'

const CUSTOM = '\u0000custom'

/** The custom environment names already used by any host, cluster, Redis or S3 connection, so a name typed once is offered again. */
function useKnownEnvs(): string[] {
  const be = useBackend()
  const [known, setKnown] = useState<string[]>([])
  useEffect(() => {
    let live = true
    const safe = <T,>(p: () => Promise<T[]>) => p().then(r => r ?? [], () => [] as T[])
    Promise.all([safe(() => be.hosts.listHosts({})), safe(() => be.clusters.list()), safe(() => be.redisConns.list()), safe(() => be.s3Conns.list())])
      .then(lists => live && setKnown(customEnvs(...lists)))
    return () => { live = false }
  }, [be])
  return known
}

/**
 * The environment of a host or connection: none, dev, staging, prod, a name the user made up before, or "Custom…" to type a
 * new one (uat, qa, prod-eu…). Only prod turns on the production safeguards; the production spellings are folded to prod.
 */
export function EnvPicker({value, onChange, hints = false, noneLabel}: {value: Env; onChange(v: Env): void; /** small print under the built-in names */ hints?: boolean; noneLabel?: string}) {
  const t = useT()
  const known = useKnownEnvs()
  const isBuiltin = !value || (BUILTIN_ENVS as readonly string[]).includes(value)
  const [typing, setTyping] = useState(false)
  const [draft, setDraft] = useState('')
  const customs = [...new Set([...known, ...(isBuiltin ? [] : [value])])].sort()
  const options = [
    {value: '', label: noneLabel ?? t('No environment')},
    {value: 'dev', label: 'dev', hint: hints ? t('development') : undefined},
    {value: 'staging', label: 'staging', hint: hints ? t('pre-production') : undefined},
    {value: 'prod', label: hints ? 'prod' : t('prod (production)'), hint: hints ? t('production: shown in red') : undefined},
    ...customs.map(c => ({value: c, label: c, hint: hints ? t('custom') : undefined})),
    {value: CUSTOM, label: t('Custom…'), hint: hints ? t('type your own name, such as uat or qa') : undefined},
  ]
  const typed = normalizeEnv(draft)
  const bad = !validEnvName(typed)
  return (
    <>
      <Select label={t('Environment')} value={typing ? CUSTOM : value} options={options}
        onChange={v => {
          if (v === CUSTOM) { setTyping(true); setDraft(''); return }
          setTyping(false); onChange(v)
        }} />
      {typing && (
        <>
          <input aria-label={t('Custom environment')} value={draft} autoFocus spellCheck={false} autoComplete="off" maxLength={32}
            placeholder={t('Environment name, such as uat or qa')} aria-invalid={bad || undefined}
            onChange={e => { setDraft(e.target.value); const n = normalizeEnv(e.target.value); if (validEnvName(n)) onChange(n) }} />
          <div className={bad ? 'field-error' : 'muted'}>
            {bad ? t('Use up to 32 letters, digits, dots, dashes or underscores, starting with a letter or digit.')
              : typed === 'prod' ? t('This is saved as prod, with the production safeguards.')
              : t('Only prod gets the production safeguards, such as the red marks and the extra confirmations.')}
          </div>
        </>
      )}
    </>
  )
}

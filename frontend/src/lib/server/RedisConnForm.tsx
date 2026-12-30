import {useState} from 'react'
import {useBackend} from '../backend'
import {useT} from '../i18n'
import {Section, SidePanel} from '../ui/Modal'
import {EnvPicker} from '../ui/EnvPicker'
import {Select} from '../ui/Select'
import {errMsg} from '../util'
import {GroupPicker} from './ClusterForm'
import {DraftNotice, useDraft, useKeepDraft, useRemount} from '../ui/formDraft'
import type {Env, Group, RedisConn, RedisConnInput, RedisInfo} from '../types'

type TestState = {status: 'idle' | 'busy'} | {status: 'ok'; info: RedisInfo} | {status: 'error'; message: string}

/** Dials the address(es) typed so far, with nothing saved: tries before committing to a connection that may be wrong. */
function TestConnectionButton({addresses, username, password, tls, db}: {addresses: string; username: string; password: string; tls: boolean; db: number}) {
  const be = useBackend()
  const t = useT()
  const [state, setState] = useState<TestState>({status: 'idle'})
  const run = async () => {
    setState({status: 'busy'})
    try {
      const info = await be.redisConns.test({label: '', group_id: '', env: '', addresses: addresses.trim(), username: username.trim(), password, tls, db})
      setState({status: 'ok', info})
    } catch (e) { setState({status: 'error', message: errMsg(e)}) }
  }
  return (
    <div className="row">
      <button type="button" onClick={() => void run()} disabled={state.status === 'busy' || !addresses.trim()}>{state.status === 'busy' ? t('Testing…') : t('Test connection')}</button>
      {state.status === 'ok' && (
        <span className="sp-note" role="status">
          {t('Connected')} · {state.info.mode === 'cluster' ? t('Cluster · {version}', {version: state.info.version}) : t('Standalone · {version}', {version: state.info.version})}
        </span>
      )}
      {state.status === 'error' && <div className="error" role="alert">{state.message}</div>}
    </div>
  )
}

/** Add a standalone Redis (or Redis Cluster) connection, reached directly by address with no SSH host in between. */
type AddProps = {groups: Group[]; onClose(): void; onSaved(c: RedisConn): void; onGroupCreated?(g: Group): void}
type RedisDraft = {label: string; env: Env; groupId: string; addresses: string; username: string; tls: boolean; db: number}

export function RedisConnAddForm(props: AddProps) {
  const [gen, restart] = useRemount()
  return <RedisConnAddInner key={gen} {...props} onDiscardDraft={restart} />
}

function RedisConnAddInner({groups, onClose, onSaved, onGroupCreated, onDiscardDraft}: AddProps & {onDiscardDraft(): void}) {
  const be = useBackend()
  const t = useT()
  const draft = useDraft<RedisDraft>('redis:new')
  const d = draft.saved
  const [label, setLabel] = useState(d?.label ?? '')
  const [env, setEnv] = useState<Env>(d?.env ?? '')
  const [groupId, setGroupId] = useState(d?.groupId ?? '')
  const [addresses, setAddresses] = useState(d?.addresses ?? '')
  const [username, setUsername] = useState(d?.username ?? '')
  const [password, setPassword] = useState('') // never kept in a draft
  const [tls, setTls] = useState(d?.tls ?? false)
  const [db, setDb] = useState(d?.db ?? 0)
  const dirty = useKeepDraft<RedisDraft>(draft, {label, env, groupId, addresses, username, tls, db})
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const save = async () => {
    setErr('')
    if (!label.trim()) return setErr(t('Name is required'))
    if (!addresses.trim()) return setErr(t('At least one address is required'))
    setBusy(true)
    const input: RedisConnInput = {label: label.trim(), group_id: groupId, env, addresses: addresses.trim(), username: username.trim(), password, tls, db}
    try { const c = await be.redisConns.add(input); draft.finish(); onSaved(c) } catch (e) { setErr(errMsg(e)); setBusy(false) }
  }
  return (
    <SidePanel dirty={dirty} title={t('Add connection')} onClose={onClose} footer={<><button onClick={onClose}>{t('Cancel')}</button><button className="primary" disabled={busy} onClick={() => void save()}>{t('Add')}</button></>}>
      {d && <DraftNotice at={draft.at} secrets onDiscard={() => { draft.finish(); onDiscardDraft() }} />}
      <Section title={t('General')}>
        <input aria-label={t('Connection name')} value={label} onChange={e => setLabel(e.target.value)} placeholder={t('Name')} autoFocus />
        <EnvPicker value={env} onChange={setEnv} />
        <GroupPicker groups={groups} kind="redis" value={groupId} onChange={setGroupId} onCreated={onGroupCreated} saveLabel={t('Add')} />
      </Section>
      <Section title={t('Connection')}>
        <label>{t('Address(es) (host:port, comma-separated for a cluster’s seed nodes)')}<input value={addresses} onChange={e => setAddresses(e.target.value)} placeholder="127.0.0.1:6379, 127.0.0.1:6380" /></label>
        <label>{t('Username (optional, ACL)')}<input value={username} onChange={e => setUsername(e.target.value)} autoComplete="off" /></label>
        <label>{t('Password (optional)')}<input type="password" value={password} onChange={e => setPassword(e.target.value)} autoComplete="off" /></label>
        <label>{t('Database index')}<input type="number" min={0} max={15} value={db} onChange={e => setDb(Number(e.target.value) || 0)} /></label>
        <label className="sp-check"><input type="checkbox" checked={tls} onChange={e => setTls(e.target.checked)} /> {t('Use TLS')}</label>
        <TestConnectionButton addresses={addresses} username={username} password={password} tls={tls} db={db} />
      </Section>
      {err && <div className="error" role="alert">{err}</div>}
    </SidePanel>
  )
}

/** Edit a Redis connection: everything but the password can be changed freely; the password is left as it is unless a new one is typed. */
type EditProps = {conn: RedisConn; groups: Group[]; onClose(): void; onSaved(c: RedisConn): void; onGroupCreated?(g: Group): void}

export function RedisConnEditForm(props: EditProps) {
  const [gen, restart] = useRemount()
  return <RedisConnEditInner key={gen} {...props} onDiscardDraft={restart} />
}

function RedisConnEditInner({conn, groups, onClose, onSaved, onGroupCreated, onDiscardDraft}: EditProps & {onDiscardDraft(): void}) {
  const be = useBackend()
  const t = useT()
  const draft = useDraft<RedisDraft>('redis:edit:' + conn.id)
  const d = draft.saved
  const [label, setLabel] = useState(d?.label ?? conn.label)
  const [env, setEnv] = useState<Env>(d?.env ?? conn.env ?? '')
  const [groupId, setGroupId] = useState(d?.groupId ?? conn.group_id ?? '')
  const [addresses, setAddresses] = useState(d?.addresses ?? conn.addresses)
  const [username, setUsername] = useState(d?.username ?? conn.username ?? '')
  const [password, setPassword] = useState('') // never kept in a draft
  const [tls, setTls] = useState(d?.tls ?? !!conn.tls)
  const [db, setDb] = useState(d?.db ?? conn.db ?? 0)
  const dirty = useKeepDraft<RedisDraft>(draft, {label, env, groupId, addresses, username, tls, db})
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const save = async () => {
    setErr('')
    if (!label.trim()) return setErr(t('Name is required'))
    if (!addresses.trim()) return setErr(t('At least one address is required'))
    setBusy(true)
    const input: RedisConnInput = {label: label.trim(), group_id: groupId, env, addresses: addresses.trim(), username: username.trim(), password, tls, db}
    try { const c = await be.redisConns.update(conn.id, input); draft.finish(); onSaved(c) } catch (e) { setErr(errMsg(e)); setBusy(false) }
  }
  return (
    <SidePanel dirty={dirty} title={t('Edit connection')} onClose={onClose} footer={<><button onClick={onClose}>{t('Cancel')}</button><button className="primary" disabled={busy} onClick={() => void save()}>{t('Save')}</button></>}>
      {d && <DraftNotice at={draft.at} secrets onDiscard={() => { draft.finish(); onDiscardDraft() }} />}
      <Section title={t('General')}>
        <input aria-label={t('Connection name')} value={label} onChange={e => setLabel(e.target.value)} autoFocus />
        <EnvPicker value={env} onChange={setEnv} />
        <GroupPicker groups={groups} kind="redis" value={groupId} onChange={setGroupId} onCreated={onGroupCreated} />
      </Section>
      <Section title={t('Connection')}>
        <label>{t('Address(es) (host:port, comma-separated for a cluster’s seed nodes)')}<input value={addresses} onChange={e => setAddresses(e.target.value)} /></label>
        <label>{t('Username (optional, ACL)')}<input value={username} onChange={e => setUsername(e.target.value)} autoComplete="off" /></label>
        <label>{t('Password')}<input type="password" value={password} onChange={e => setPassword(e.target.value)} autoComplete="off" placeholder={t('Leave empty to keep the current password')} /></label>
        <label>{t('Database index')}<input type="number" min={0} max={15} value={db} onChange={e => setDb(Number(e.target.value) || 0)} /></label>
        <label className="sp-check"><input type="checkbox" checked={tls} onChange={e => setTls(e.target.checked)} /> {t('Use TLS')}</label>
        <TestConnectionButton addresses={addresses} username={username} password={password} tls={tls} db={db} />
      </Section>
      {err && <div className="error" role="alert">{err}</div>}
    </SidePanel>
  )
}

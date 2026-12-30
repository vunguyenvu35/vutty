import {useState} from 'react'
import {useBackend} from '../backend'
import {useT} from '../i18n'
import {Section, SidePanel} from '../ui/Modal'
import {Select} from '../ui/Select'
import {errMsg} from '../util'
import {ENV_OPTIONS, GroupPicker} from './ClusterForm'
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
export function RedisConnAddForm({groups, onClose, onSaved, onGroupCreated}: {groups: Group[]; onClose(): void; onSaved(c: RedisConn): void; onGroupCreated?(g: Group): void}) {
  const be = useBackend()
  const t = useT()
  const [label, setLabel] = useState('')
  const [env, setEnv] = useState<Env>('')
  const [groupId, setGroupId] = useState('')
  const [addresses, setAddresses] = useState('')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [tls, setTls] = useState(false)
  const [db, setDb] = useState(0)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const save = async () => {
    setErr('')
    if (!label.trim()) return setErr(t('Name is required'))
    if (!addresses.trim()) return setErr(t('At least one address is required'))
    setBusy(true)
    const input: RedisConnInput = {label: label.trim(), group_id: groupId, env, addresses: addresses.trim(), username: username.trim(), password, tls, db}
    try { onSaved(await be.redisConns.add(input)) } catch (e) { setErr(errMsg(e)); setBusy(false) }
  }
  return (
    <SidePanel title={t('Add connection')} onClose={onClose} footer={<><button onClick={onClose}>{t('Cancel')}</button><button className="primary" disabled={busy} onClick={() => void save()}>{t('Add')}</button></>}>
      <Section title={t('General')}>
        <input aria-label={t('Connection name')} value={label} onChange={e => setLabel(e.target.value)} placeholder={t('Name')} autoFocus />
        <Select label={t('Environment')} value={env} onChange={v => setEnv(v as Env)} options={ENV_OPTIONS(t)} />
        <GroupPicker groups={groups} value={groupId} onChange={setGroupId} onCreated={onGroupCreated} />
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
export function RedisConnEditForm({conn, groups, onClose, onSaved, onGroupCreated}: {conn: RedisConn; groups: Group[]; onClose(): void; onSaved(c: RedisConn): void; onGroupCreated?(g: Group): void}) {
  const be = useBackend()
  const t = useT()
  const [label, setLabel] = useState(conn.label)
  const [env, setEnv] = useState<Env>(conn.env ?? '')
  const [groupId, setGroupId] = useState(conn.group_id ?? '')
  const [addresses, setAddresses] = useState(conn.addresses)
  const [username, setUsername] = useState(conn.username ?? '')
  const [password, setPassword] = useState('')
  const [tls, setTls] = useState(!!conn.tls)
  const [db, setDb] = useState(conn.db ?? 0)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const save = async () => {
    setErr('')
    if (!label.trim()) return setErr(t('Name is required'))
    if (!addresses.trim()) return setErr(t('At least one address is required'))
    setBusy(true)
    const input: RedisConnInput = {label: label.trim(), group_id: groupId, env, addresses: addresses.trim(), username: username.trim(), password, tls, db}
    try { onSaved(await be.redisConns.update(conn.id, input)) } catch (e) { setErr(errMsg(e)); setBusy(false) }
  }
  return (
    <SidePanel title={t('Edit connection')} onClose={onClose} footer={<><button onClick={onClose}>{t('Cancel')}</button><button className="primary" disabled={busy} onClick={() => void save()}>{t('Save')}</button></>}>
      <Section title={t('General')}>
        <input aria-label={t('Connection name')} value={label} onChange={e => setLabel(e.target.value)} autoFocus />
        <Select label={t('Environment')} value={env} onChange={v => setEnv(v as Env)} options={ENV_OPTIONS(t)} />
        <GroupPicker groups={groups} value={groupId} onChange={setGroupId} onCreated={onGroupCreated} />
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

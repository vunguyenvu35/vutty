import {useCallback, useEffect, useState} from 'react'
import {useBackend} from '../backend'
import {useT} from '../i18n'
import {errMsg} from '../util'
import {useConfirm} from '../ui/Confirm'
import {useToast} from '../ui/Toast'
import {RedisKeys} from './RedisKeys'
import {RedisOverview} from './RedisOverview'
import {RedisNodes} from './RedisNodes'
import {RedisCli} from './RedisCli'
import {IconDatabase} from '../ui/Icons'
import {Err} from './shared'
import type {Host, RedisDBList, RedisInfo, RedisNode} from '../types'

const addrKey = (hostId: string) => 'vutty.redis.address.' + hostId
const rememberedAddr = (hostId: string): string => { try { return localStorage.getItem(addrKey(hostId)) || '127.0.0.1:6379' } catch { return '127.0.0.1:6379' } }
const rememberAddr = (hostId: string, addr: string) => { try { localStorage.setItem(addrKey(hostId), addr) } catch { /* not remembered */ } }

type View = 'overview' | 'keys' | 'nodes' | 'cli'

/** The first-connect form: asked once per host (the address is remembered; the password never is). */
function Connect({hostId, onConnect}: {hostId: string; onConnect(address: string, username: string, password: string, tls: boolean, db: number): Promise<void>}) {
  const t = useT()
  const [address, setAddress] = useState(() => rememberedAddr(hostId))
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [tls, setTls] = useState(false)
  const [db, setDb] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError('')
    try { await onConnect(address.trim(), username.trim(), password, tls, db) } catch (e) { setError(errMsg(e)) } finally { setBusy(false) }
  }
  return (
    <form className="sp-view sp-form" onSubmit={submit}>
      <p className="sp-note">{t('Connect to the Redis reached from this server (often 127.0.0.1, its own address, if Redis runs on it too).')}</p>
      <label>{t('Address (host:port)')}<input value={address} onChange={e => setAddress(e.target.value)} placeholder="127.0.0.1:6379" required /></label>
      <label>{t('Username (optional, ACL)')}<input value={username} onChange={e => setUsername(e.target.value)} autoComplete="off" /></label>
      <label>{t('Password (optional)')}<input type="password" value={password} onChange={e => setPassword(e.target.value)} autoComplete="off" /></label>
      <label>{t('Database index')}<input type="number" min={0} max={15} value={db} onChange={e => setDb(Number(e.target.value) || 0)} /></label>
      <label className="sp-check"><input type="checkbox" checked={tls} onChange={e => setTls(e.target.checked)} /> {t('Use TLS')}</label>
      <Err error={error} />
      <button type="submit" className="primary" disabled={busy}>{busy ? t('Connecting…') : t('Connect')}</button>
    </form>
  )
}

/** Empties the database the tab is connected to: asked for with a confirm dialog, like every other destructive action here. */
function FlushButton({sid, db}: {sid: string; db: number}) {
  const be = useBackend()
  const t = useT()
  const confirm = useConfirm()
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const run = async () => {
    if (!(await confirm(t('Empty database {n}? Every key in it is deleted. This cannot be undone.', {n: db}), {confirmLabel: t('Empty database'), danger: true}))) return
    setBusy(true)
    try { await be.server.redisFlush(sid); toast.info(t('The database is now empty.')) } catch (e) { toast.error(errMsg(e)) } finally { setBusy(false) }
  }
  return <button className="danger" onClick={run} disabled={busy}>{t('Empty database')}</button>
}

/**
 * The Redis tab of the Server panel: connects once (asked, or remembered), then Overview, Keys and, on a cluster, Nodes.
 * A standalone connection (RedisConnPanel) is already connected when it gives initialInfo, and has no host of its own to
 * remember an address against: the Connect form and "Change connection" never show then.
 */
/**
 * Picks the database the whole tab works on. Switching rebuilds the tab's connections on the server, so the Overview,
 * Keys and CLI all move together; the list is read again each time it is opened, for fresh key counts.
 */
function DBPicker({sid, db, onSwitched}: {sid: string; db: number; onSwitched(info: RedisInfo): void}) {
  const be = useBackend()
  const t = useT()
  const toast = useToast()
  const [list, setList] = useState<RedisDBList | null>(null)
  const [busy, setBusy] = useState(false)
  const reload = useCallback(() => { be.server.redisDatabases(sid).then(setList, () => { /* the picker still offers 0-15 */ }) }, [be, sid])
  useEffect(() => { reload() }, [reload, db])
  const count = Math.max(list?.count ?? 16, db + 1)
  const keysIn = (i: number) => list?.dbs.find(d => d.index === i)?.keys ?? 0
  const pick = async (next: number) => {
    if (next === db) return
    setBusy(true)
    try { onSwitched(await be.server.redisSelectDB(sid, next)) } catch (e) { toast.error(errMsg(e)) } finally { setBusy(false) }
  }
  return (
    <label className={'rd-db' + (busy ? ' busy' : '')} title={t('The database this tab works on')}>
      <IconDatabase size={13} />
      <select value={db} disabled={busy} onFocus={reload} onMouseDown={reload} onChange={e => void pick(Number(e.target.value))} aria-label={t('Database')}>
        {Array.from({length: count}, (_, i) => (
          <option key={i} value={i}>{keysIn(i) ? t('db{n} · {keys} keys', {n: i, keys: keysIn(i).toLocaleString()}) : t('db{n} · empty', {n: i})}</option>
        ))}
      </select>
    </label>
  )
}

export function Redis({sid, host, visible, initialInfo}: {sid: string; host?: Host; visible: boolean; initialInfo?: RedisInfo}) {
  const be = useBackend()
  const t = useT()
  const [info, setInfo] = useState<RedisInfo | null>(initialInfo ?? null)
  const [view, setView] = useState<View>('overview')
  const [node, setNode] = useState<{sid: string; info: RedisInfo; address: string} | null>(null)
  // the database the tab works on; Overview and Keys remount on a switch so nothing from the old one stays on screen
  const [db, setDb] = useState(initialInfo?.db ?? 0)
  const switched = (next: number) => { setDb(next); setInfo(i => (i ? {...i, db: next} : i)) }

  const connect = async (address: string, username: string, password: string, tls: boolean, db: number) => {
    const i = await be.server.redisConnect(sid, address, username, password, tls, db)
    if (host) rememberAddr(host.id, address)
    setInfo(i)
    setDb(i.db ?? db)
  }

  if (!info) return <Connect hostId={host?.id ?? ''} onConnect={connect} />

  const openNode = (n: RedisNode, opened: {sid: string; info: RedisInfo}) => {
    setNode({sid: opened.sid, info: opened.info, address: n.address})
    setView('overview')
  }
  const closeNode = () => {
    if (node) void be.server.close(node.sid)
    setNode(null)
    setView('nodes')
  }

  const activeSid = node ? node.sid : sid
  const activeInfo = node ? node.info : info

  return (
    <div className="sp" role="region" aria-label={t('Redis')}>
      <div className="sp-bar rd-top">
        <div className="segmented" role="group" aria-label={t('Redis views')}>
          <button aria-pressed={view === 'overview'} className={view === 'overview' ? 'on' : ''} onClick={() => setView('overview')}>{t('Overview')}</button>
          <button aria-pressed={view === 'keys'} className={view === 'keys' ? 'on' : ''} onClick={() => setView('keys')}>{t('Keys')}</button>
          {info.mode === 'cluster' && !node && <button aria-pressed={view === 'nodes'} className={view === 'nodes' ? 'on' : ''} onClick={() => setView('nodes')}>{t('Nodes')}</button>}
          <button aria-pressed={view === 'cli'} className={view === 'cli' ? 'on' : ''} onClick={() => setView('cli')}>{t('CLI')}</button>
        </div>
        {node && <span className="sp-note">{t('Node: {address}', {address: node.address})}</span>}
        <span className="sp-note">{activeInfo.mode === 'cluster' ? t('Cluster · {version}', {version: activeInfo.version}) : t('Standalone · {version}', {version: activeInfo.version})}</span>
        {!node && info.mode !== 'cluster' && <DBPicker sid={sid} db={db} onSwitched={i => switched(i.db ?? 0)} />}
        {node && <button onClick={closeNode}>{t('Back to nodes')}</button>}
        <FlushButton sid={activeSid} db={node ? 0 : db} />
        {!node && !initialInfo && <button onClick={() => setInfo(null)}>{t('Change connection')}</button>}
      </div>
      <div className="sp-keep fill" hidden={view !== 'overview'}><RedisOverview key={activeSid + ':' + (node ? 0 : db)} sid={activeSid} visible={visible && view === 'overview'} /></div>
      <div className="sp-keep fill" hidden={view !== 'keys'}><RedisKeys key={activeSid + ':' + (node ? 0 : db)} sid={activeSid} onServerInfo={() => setView('overview')} /></div>
      {info.mode === 'cluster' && !node && <div className="sp-keep" hidden={view !== 'nodes'}><RedisNodes sid={sid} onOpen={openNode} /></div>}
      <div className="sp-keep fill" hidden={view !== 'cli'}><RedisCli key={activeSid} sid={activeSid} onSwitchedDB={node ? undefined : switched} /></div>
    </div>
  )
}

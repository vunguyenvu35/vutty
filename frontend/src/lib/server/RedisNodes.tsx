import {useState} from 'react'
import {useBackend} from '../backend'
import {useT} from '../i18n'
import {errMsg} from '../util'
import {Err, Loading, Toolbar, useLoad} from './shared'
import type {RedisNode, RedisNodeSession} from '../types'

/** The Nodes view of a Redis Cluster: one row per shard (from CLUSTER NODES). Picking a row opens that node's own keyspace. */
export function RedisNodes({sid, onOpen}: {sid: string; onOpen(node: RedisNode, opened: RedisNodeSession): void}) {
  const be = useBackend()
  const t = useT()
  const {data: nodes, error, busy, reload} = useLoad<RedisNode[]>(() => be.server.redisNodes(sid), null)
  const [opening, setOpening] = useState('')
  const [openError, setOpenError] = useState('')

  const open = async (n: RedisNode) => {
    setOpening(n.id)
    setOpenError('')
    try { onOpen(n, await be.server.redisOpenNode(sid, n.id)) } catch (e) { setOpenError(errMsg(e)) } finally { setOpening('') }
  }

  return (
    <div className="sp-view">
      <Toolbar busy={busy} onReload={reload}>
        <span className="sp-note">{t('{n} nodes', {n: nodes?.length ?? 0})}</span>
      </Toolbar>
      <Err error={error} />
      <Err error={openError} />
      {!nodes && !error && <Loading kind="table" what={t('Loading the cluster’s nodes…')} />}
      {nodes && nodes.length > 0 && (
        <div className="sp-table k8s-wrap"><table>
          <thead><tr><th>{t('Role')}</th><th>{t('Address')}</th><th>{t('Slots')}</th><th>{t('Link')}</th><th /></tr></thead>
          <tbody>{nodes.map(n => (
            <tr key={n.id}>
              <td>{n.role === 'master' ? t('Master') : t('Replica')}{n.self && <span className="sp-pill">{t('this one')}</span>}</td>
              <td><pre className="sp-pre-inline">{n.address}</pre></td>
              <td>{n.slots || '—'}</td>
              <td><span className={'sp-pill' + (n.connected ? '' : ' bad')}>{n.connected ? t('connected') : t('disconnected')}</span></td>
              <td><button onClick={() => void open(n)} disabled={opening === n.id}>{opening === n.id ? t('Opening…') : t('Open')}</button></td>
            </tr>))}</tbody>
        </table></div>
      )}
    </div>
  )
}

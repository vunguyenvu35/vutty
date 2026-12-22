import {useBackend} from '../backend'
import {useT} from '../i18n'
import {formatBytes} from '../sftp/format'
import {Err, Loading, Toolbar, useLoad} from './shared'
import {age} from './KubernetesShared'
import type {RedisOverview as RedisOverviewData} from '../types'

const POLL_MS = 5000

/** The Overview view of the Redis tab: the server's own numbers (INFO, DBSIZE), refreshed while the tab is open. */
export function RedisOverview({sid, visible}: {sid: string; visible: boolean}) {
  const be = useBackend()
  const t = useT()
  const {data: o, error, busy, reload} = useLoad<RedisOverviewData>(() => be.server.redisOverview(sid), visible ? POLL_MS : null)
  if (!o) return <><Err error={error} />{!error && <Loading kind="overview" what={t('Loading…')} />}</>
  const total = o.keyspace_hits + o.keyspace_misses
  const hitRate = total > 0 ? Math.round((o.keyspace_hits / total) * 100) : null
  return (
    <div className="sp-view">
      <Toolbar busy={busy} onReload={reload}>
        <span className="sp-note">{t('{version} · {role}', {version: o.version || '?', role: o.role || '?'})}</span>
      </Toolbar>
      <Err error={error} />
      <div className="sp-grid">
        <div className="sp-card"><h3>{t('Uptime')}</h3><div className="sp-big sp-big-sm">{age(o.uptime_sec)}</div></div>
        <div className="sp-card"><h3>{t('Connected clients')}</h3><div className="sp-big">{o.connected_clients}</div></div>
        <div className="sp-card"><h3>{t('Memory used')}</h3><div className="sp-big sp-big-sm">{o.used_memory_human || formatBytes(o.used_memory)}</div></div>
        <div className="sp-card"><h3>{t('Keys')}</h3><div className="sp-big">{o.db_size}</div><div className="sp-note">{t('in this database')}</div></div>
        <div className="sp-card"><h3>{t('Ops / sec')}</h3><div className="sp-big">{o.ops_per_sec}</div></div>
        <div className="sp-card">
          <h3>{t('Keyspace hit rate')}</h3>
          <div className="sp-big">{hitRate === null ? '—' : hitRate + '%'}</div>
          <div className="sp-note">{t('{hits} hits · {misses} misses', {hits: o.keyspace_hits, misses: o.keyspace_misses})}</div>
        </div>
      </div>
    </div>
  )
}

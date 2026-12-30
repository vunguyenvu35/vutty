import {useEffect, useRef, useState} from 'react'
import {useBackend} from '../backend'
import {useT} from '../i18n'
import {errMsg} from '../util'
import {Redis} from './Redis'
import {Loading} from './shared'
import type {RedisConn, RedisInfo} from '../types'

type Phase = 'connecting' | 'ready' | 'closed'

/**
 * A standalone Redis (or Redis Cluster) connection tab, reached directly by address with no SSH host in between. The
 * session is opened when the tab shows and closed when it goes away; the password, if any, is read from the vault by
 * the backend and never seen here.
 */
export function RedisConnPanel({conn, visible}: {conn: RedisConn; visible: boolean}) {
  const be = useBackend()
  const t = useT()
  const [attempt, setAttempt] = useState(0)
  const [phase, setPhase] = useState<Phase>('connecting')
  const [reason, setReason] = useState('')
  const [sid, setSid] = useState('')
  const [info, setInfo] = useState<RedisInfo | null>(null)
  const alive = useRef(true)

  useEffect(() => {
    alive.current = true
    let opened = ''
    setPhase('connecting')
    setReason('')
    setSid('')
    setInfo(null)
    ;(async () => {
      try {
        const r = await be.redisConns.open(conn.id)
        if (!alive.current) { void be.server.close(r.sid).catch(() => {}); return }
        opened = r.sid
        setSid(r.sid)
        setInfo(r.info)
        setPhase('ready')
      } catch (e) {
        if (alive.current) { setPhase('closed'); setReason(errMsg(e)) }
      }
    })()
    return () => {
      alive.current = false
      if (opened) void be.server.close(opened).catch(() => {})
    }
  }, [be, conn.id, attempt])

  return (
    <div className="sp" role="region" aria-label={t('Redis connection {name}', {name: conn.label})}>
      <div className="sp-head">
        <h1>{conn.label}</h1>
        <span>{conn.addresses}</span>
        {conn.env === 'prod' && <span className="sp-pill bad" title={t('This connection is marked production')}>PROD</span>}
      </div>
      {phase === 'ready' && sid && info ? (
        <div className="sp-body"><Redis key={sid + ':' + attempt} sid={sid} visible={visible} initialInfo={info} /></div>
      ) : (
        <div className="sp-notice">
          {phase === 'connecting' && <Loading kind="overview" what={t('Opening {name}…', {name: conn.label})} />}
          {phase === 'closed' && (
            <div className="side-empty" role="alert">
              <div>{reason || t('Disconnected.')}</div>
              <button onClick={() => setAttempt(a => a + 1)}>{t('Try again')}</button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

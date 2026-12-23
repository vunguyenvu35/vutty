import {useEffect, useRef, useState} from 'react'
import {useBackend} from '../backend'
import {useT} from '../i18n'
import {errMsg} from '../util'

type Entry = {command: string; output: string; error?: boolean}

/**
 * A redis-cli-style prompt: type a command, see its reply formatted the way redis-cli prints it (quoted arguments
 * allowed, e.g. SET "my key" "hello world"). It runs the command exactly as typed, destructive ones included, with no
 * confirmation of its own — the same trust a terminal already gets elsewhere in this app.
 */
export function RedisCli({sid, onSwitchedDB}: {sid: string; onSwitchedDB?(db: number): void}) {
  const be = useBackend()
  const t = useT()
  const [history, setHistory] = useState<Entry[]>([])
  const [line, setLine] = useState('')
  const [busy, setBusy] = useState(false)
  const [pos, setPos] = useState<number | null>(null) // index into past commands, for the ↑/↓ history
  const endRef = useRef<HTMLDivElement>(null)

  useEffect(() => { endRef.current?.scrollIntoView?.({block: 'nearest'}) }, [history])

  const run = async () => {
    const cmd = line.trim()
    if (!cmd || busy) return
    setBusy(true)
    setPos(null)
    try {
      const r = await be.server.redisCommand(sid, cmd)
      setHistory(h => [...h, {command: cmd, output: r.output}])
      setLine('')
      if (r.switched_db !== undefined) onSwitchedDB?.(r.switched_db) // SELECT moved the whole tab: the other views reload
    } catch (e) {
      setHistory(h => [...h, {command: cmd, output: errMsg(e), error: true}])
    } finally {
      setBusy(false)
    }
  }

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') { e.preventDefault(); void run(); return }
    const commands = history.map(h => h.command)
    if (e.key === 'ArrowUp' && commands.length) {
      e.preventDefault()
      const next = pos === null ? commands.length - 1 : Math.max(0, pos - 1)
      setPos(next)
      setLine(commands[next])
    } else if (e.key === 'ArrowDown' && pos !== null) {
      e.preventDefault()
      const next = pos + 1
      if (next >= commands.length) { setPos(null); setLine('') } else { setPos(next); setLine(commands[next]) }
    }
  }

  return (
    <div className="sp-view fill">
      <p className="sp-note">{t('Runs the command exactly as typed, destructive ones (FLUSHALL, DEL…) included: there is no confirmation here, the same as a terminal.')}</p>
      <div className="sp-log" role="log" aria-label={t('Redis CLI')}>
        {history.map((h, i) => (
          <div key={i}>
            <div className="sp-log-line sp-cli-cmd">{h.command}</div>
            <div className={'sp-log-line' + (h.error ? ' err' : '')}>{h.output}</div>
          </div>
        ))}
        <div ref={endRef} />
      </div>
      <div className="sp-bar">
        <span className="sp-cli-prompt" aria-hidden="true">{'>'}</span>
        <input className="sp-cli-input" value={line} onChange={e => setLine(e.target.value)} onKeyDown={onKeyDown}
          placeholder={t('e.g. GET mykey')} disabled={busy} autoFocus aria-label={t('Redis command')} />
        <button onClick={() => void run()} disabled={busy || !line.trim()}>{busy ? t('Running…') : t('Run')}</button>
        {history.length > 0 && <button onClick={() => setHistory([])}>{t('Clear history')}</button>}
      </div>
    </div>
  )
}

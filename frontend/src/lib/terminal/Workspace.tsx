import {draggingPane, draggingTab, isTerminalTab, leaves, SFTP_TAB_ID, PANE_DRAG, paneRects, setDraggingPane, sideOf, TAB_DRAG, type DropSide, type Rect, type Tab} from '../layout'
import {baseHostId, protocolOf} from '../hostId'
import {lazy, Suspense, useEffect, useRef, useState} from 'react'
import {SftpBrowser} from '../sftp/SftpBrowser'
import {ServerPanel} from '../server/ServerPanel'
import {ClusterPanel} from '../server/ClusterPanel'
import {RedisConnPanel} from '../server/RedisConnPanel'
import {writeToPane} from './panes'
import {formatCombo} from '../shortcuts/shortcuts'
import {OsIcon} from '../ui/OsIcon'
import {IconBroadcast, IconClose, IconGrip, IconMaximizePane, IconMinimizePane, IconPopOut} from '../ui/Icons'
import {TerminalPane} from './TerminalPane'
import {NewTabScreen} from '../shell/NewTabScreen'
import {ProtocolScreen, type Protocol} from './ProtocolScreen'
// the viewer (noVNC) is loaded when a VNC tab is first shown
const VncViewer = lazy(() => import('../vnc/VncViewer').then(m => ({default: m.VncViewer})))
import type {Cluster, Group, Host, RedisConn, Settings} from '../types'
import {resolveTerminalTheme} from './themes'
import type {Appearance} from '../settings/appearance'
import {useT} from '../i18n'
import {AssistantMascot, MascotFigure, characterOf} from '../assistant/Mascot'

interface Props {
  tabs: Tab[]
  /** id of the visible terminal tab; '' while the home (Vaults) tab is shown */
  activeTab: string
  settings: Settings
  appearance: Appearance
  /** effective shortcut for every action (see lib/shortcuts) */
  shortcuts: Record<string, string>
  /** the saved hosts: one with its own terminal theme overrides the one from Settings */
  hosts?: Host[]
  onFocusPane(tabId: string, paneId: string): void
  onPaneExit(tabId: string, paneId: string): void
  /** the user closes one pane of a split tab (the × on the pane) */
  onClosePane(tabId: string, paneId: string): void
  /** the Broadcast button of a pane header */
  onToggleBroadcast?(tabId: string): void
  /** the maximise button of a pane header */
  onToggleZoom?(tabId: string, paneId: string): void
  /** the button of a pane header that takes the pane out of its split into a tab of its own */
  onPopPane?(tabId: string, paneId: string): void
  /** a tab was dropped on a side of a pane: split the pane there */
  onDropTab?(targetTabId: string, paneId: string, sourceTabId: string, side: DropSide): void
  /** a pane, dragged by its header, was dropped on a side of another pane (of this tab or of another one) */
  onMovePane?(fromTabId: string, paneId: string, toTabId: string, toPaneId: string, side: DropSide): void
  /** a tab that asked which protocol to use got its answer */
  onProtocol?(tabId: string, protocol: Protocol): void
  /** a Server tab's "Access host": a terminal on the same host in a new tab */
  onAccessHost?(host: Host): void
  /** the Shell of a Kubernetes pod: a terminal tab on the same host that runs this line */
  onShell?(host: Host, command: string, title: string): void
  onPodShell?(hostId: string, title: string, prod: boolean): void
  /** a blank tab: a host was picked, or an open tab */
  onOpenFromNewTab?(tabId: string, h: Host): void
  onSelectTab?(id: string): void
  /** a blank tab becomes a terminal on this computer */
  onLocalFromNewTab?(tabId: string): void
  groups?: Group[]
  /** the clusters reached with a kubeconfig: a cluster tab shows the one its leaf names */
  clusters?: Cluster[]
  /** standalone Redis connections, reached directly by address: a redisconn tab shows the one its leaf names */
  redisConns?: RedisConn[]
  /** close a whole tab (the Close button of the connecting / protocol screens) */
  onCloseTab?(tabId: string): void
  /** the Show logs button of the connecting screen */
  onShowLogs?(): void
  /** what the Settings tab shows (the tab stays mounted while another one is in front, so its state is kept) */
  renderSettings?(): JSX.Element | null
  /** the picture drawn faintly over the terminals (a data: URL), and how strongly, in percent */
  background?: string
  backgroundOpacity?: number
  /** the assistant's robot in the corner of a terminal: clicking it opens the assistant */
  onOpenAssistant?(): void
  /** which character the assistant is (Settings → Terminal) */
  character?: string
  /** the robot's ×; without onOpenAssistant there is no robot */
  onHideMascot?(): void
  /** the chat with the assistant, drawn as a speech bubble above the robot (in the corner when the robot is hidden) */
  assistant?: JSX.Element
  /** the chat bubble is open */
  assistantOpen?: boolean
  /** its × or Escape */
  onCloseAssistant?(): void
}

/** Recursive split-pane tree per tab. Every tab stays mounted so its sessions keep running. */
export function Workspace(p: Props) {
  const t = useT()
  // a tab dragged over a pane shows where the split would go
  const [dropAt, setDropAt] = useState<{pane: string; side: DropSide} | null>(null)
  const termTheme = resolveTerminalTheme(p.settings.terminal_theme, p.appearance).theme
  // a host's own theme wins; a Telnet pane ("telnet:<id>") belongs to the same host
  const themeFor = (hostId: string) => {
    const id = baseHostId(hostId)
    const own = p.hosts?.find(h => h.id === id)?.terminal_theme
    return own ? resolveTerminalTheme(own, p.appearance).theme : termTheme
  }
  const hostOf = (hostId: string) => p.hosts?.find(h => h.id === baseHostId(hostId))
  /** the name and the small print of a pane, for its header */
  const describe = (hostId: string, label = ''): {label: string; detail: string; os?: string} => {
    if (hostId.startsWith('kubeexec:')) return {label: label || t('Pod shell'), detail: t('kubernetes')}
    if (hostId === 'local') return {label: t('This computer'), detail: t('local shell')}
    if (hostId.startsWith('serial:')) return {label: hostId.slice('serial:'.length).split('@')[0].replace(/^\/dev\//, ''), detail: t('serial')}
    const h = hostOf(hostId)
    if (!h) return {label: hostId, detail: ''}
    if (protocolOf(hostId)) return {label: h.label, detail: [protocolOf(hostId), h.username].filter(Boolean).join(', '), os: h.os}
    return {label: h.label, detail: ['ssh', h.telnet_enabled ? 'telnet' : '', h.mosh_enabled ? 'mosh' : '', h.ftp_enabled ? (h.ftp_security ? 'ftps' : 'ftp') : '', h.rdp_enabled ? 'rdp' : '', h.vnc_enabled ? 'vnc' : '', h.username].filter(Boolean).join(', '), os: h.os}
  }
  /** "SSH host:port", "Telnet host:port", "this computer" */
  const connectLine = (hostId: string) => {
    const h = hostOf(hostId)
    if (hostId === 'local') return t('local shell')
    if (hostId.startsWith('kubeexec:')) return t('shell in a pod')
    if (!h) return hostId.startsWith('serial:') ? t('serial') : ''
    return hostId.startsWith('telnet:') ? `Telnet ${h.hostname}:${h.telnet_port || 23}` : `SSH ${h.hostname}:${h.port}`
  }
  const hint = (id: string) => (p.shortcuts[id] ? ' (' + formatCombo(p.shortcuts[id]) + ')' : '')

  /** One pane, placed at its box in the area. Every pane of every tab is a child of the same list, keyed by its id. */
  const pane = (tab: Tab, leaf: {id: string; hostId: string; initialInput?: string; label?: string; prod?: boolean}, box: Rect, shown: boolean): JSX.Element => {
    const all = leaves(tab.root)
    const many = all.length > 1
    const zoom = tab.zoomPane
    const n = leaf
    const d = describe(n.hostId, n.label)
    const index = all.findIndex(l => l.id === n.id) + 1
    const zoomed = zoom === n.id
    const rect = zoomed ? {x: 0, y: 0, w: 100, h: 100} : box
    const hidden = !shown || (!!zoom && !zoomed)
    return (
      <div key={n.id} className={'pane-wrap' + (tab.broadcast ? ' broadcasting' : '') + (many ? ' multi' : '') + (many && tab.activePane === n.id ? ' active' : '')}
        // with several panes, the one that has the keyboard is the one with the accent frame; the others are dimmed
        data-focused={many ? String(tab.activePane === n.id) : undefined}
        style={{position: 'absolute', left: rect.x + '%', top: rect.y + '%', width: rect.w + '%', height: rect.h + '%', display: hidden ? 'none' : undefined}} data-pane={n.id}
        onDragOver={e => {
          const dp = draggingPane()
          if (dp && p.onMovePane && dp.paneId !== n.id && isTerminalTab(tab) && Array.from(e.dataTransfer.types).includes(PANE_DRAG)) {
            e.preventDefault()
            const r = e.currentTarget.getBoundingClientRect()
            setDropAt({pane: n.id, side: sideOf(e.clientX - r.left, e.clientY - r.top, r.width, r.height)})
            return
          }
          const from = draggingTab()
          if (!p.onDropTab || !from || from === tab.id || !isTerminalTab(tab) || !Array.from(e.dataTransfer.types).includes(TAB_DRAG)) return
          e.preventDefault()
          const r = e.currentTarget.getBoundingClientRect()
          setDropAt({pane: n.id, side: sideOf(e.clientX - r.left, e.clientY - r.top, r.width, r.height)})
        }}
        onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as globalThis.Node | null)) setDropAt(h => (h?.pane === n.id ? null : h)) }}
        onDrop={e => {
          const r = e.currentTarget.getBoundingClientRect()
          const side = sideOf(e.clientX - r.left, e.clientY - r.top, r.width, r.height)
          setDropAt(null)
          const dp = draggingPane()
          if (dp && p.onMovePane && dp.paneId !== n.id && Array.from(e.dataTransfer.types).includes(PANE_DRAG)) {
            e.preventDefault()
            setDraggingPane(null)
            p.onMovePane(dp.tabId, dp.paneId, tab.id, n.id, side)
            return
          }
          const from = e.dataTransfer.getData(TAB_DRAG)
          if (!p.onDropTab || !from || from === tab.id) return
          e.preventDefault()
          p.onDropTab(tab.id, n.id, from, side)
        }}>
        {dropAt?.pane === n.id && <div className={'drop-hint ' + dropAt.side} aria-hidden="true" data-side={dropAt.side} />}
        <TerminalPane paneId={n.id} hostId={n.hostId} initialInput={n.initialInput} prod={n.prod ?? hostOf(n.hostId)?.env === 'prod'} confirmProd={p.settings.confirm_prod} connect={{label: d.label, os: d.os, subtitle: connectLine(n.hostId)}} onShowLogs={p.onShowLogs} onCloseTab={() => p.onCloseTab?.(tab.id)} visible={!hidden} focused={tab.activePane === n.id}
          fontSize={p.settings.font_size} fontFamily={p.settings.font_family} termTheme={themeFor(n.hostId)} searchCombo={p.shortcuts.terminal_search}
          highlight={p.settings.highlight} gpu={p.settings.gpu_renderer} copyOnSelect={p.settings.copy_on_select} rightClick={p.settings.right_click} copyCombo={p.shortcuts.terminal_copy} appCombos={[p.shortcuts.next_tab, p.shortcuts.prev_tab, p.shortcuts.toggle_suggest].filter(Boolean)} pasteCombo={p.shortcuts.terminal_paste}
          suggest={p.settings.suggest} suggestHost={p.settings.suggest_host} suggestCombo={p.shortcuts.suggest_popup}
          cursorStyle={p.settings.cursor_style} cursorBlink={p.settings.cursor_blink} scrollback={p.settings.scrollback}
          onTyped={tab.broadcast ? data => all.forEach(l => { if (l.id !== n.id) writeToPane(l.id, data) }) : undefined}
          onFocus={() => p.onFocusPane(tab.id, n.id)} onExit={() => p.onPaneExit(tab.id, n.id)} />
        {many && <div className="pane-head" role="toolbar" aria-label={t('Pane {label}', {label: d.label})}
          // the header is the handle: drag it onto a side of another pane to move the pane there, onto the tab bar to make it a tab
          draggable={!!p.onMovePane && isTerminalTab(tab)}
          onDragStart={e => { setDraggingPane({tabId: tab.id, paneId: n.id}); e.dataTransfer.setData(PANE_DRAG, n.id); e.dataTransfer.effectAllowed = 'move' }}
          onDragEnd={() => { setDraggingPane(null); setDropAt(null) }}>
          <span className="pane-grip" aria-hidden="true"><IconGrip size={14} /></span>
          <span className="pane-label">
            {d.os && <OsIcon os={d.os} size={14} />}
            <b>{d.label} ({index})</b>
            {d.detail && <span className="pane-detail">{d.detail}</span>}
          </span>
          <span className="spacer" />
          <button className={'pane-btn' + (tab.broadcast ? ' on' : '')} aria-pressed={!!tab.broadcast} aria-label={t('Broadcast input')}
            title={t('Type in every pane of this tab at once') + hint('broadcast_input')} onClick={() => p.onToggleBroadcast?.(tab.id)}>
            <IconBroadcast size={14} /> {t('Broadcast')}
          </button>
          {p.onPopPane && <button className="pane-btn icon" aria-label={t('Move pane to its own tab')} title={t('Move this pane out of the split, into a tab of its own')} onClick={() => p.onPopPane!(tab.id, n.id)}><IconPopOut size={14} /></button>}
          <button className="pane-btn icon" aria-label={zoomed ? t('Show all panes') : t('Maximize pane')} aria-pressed={zoomed}
            title={zoomed ? t('Show all panes') : t('Show only this pane')} onClick={() => p.onToggleZoom?.(tab.id, n.id)}>
            {zoomed ? <IconMinimizePane size={14} /> : <IconMaximizePane size={14} />}
          </button>
          <button className="pane-btn icon close" aria-label={t('Close pane')} title={t('Close pane')} onClick={() => p.onClosePane(tab.id, n.id)}><IconClose size={14} /></button>
        </div>}
      </div>
    )
  }

  // One flat list: the panes of every tab, the dividers, and the other kinds of tab as layers. A pane that moves to
  // another place in the layout, or to another tab, keeps its key and parent, so it is not rebuilt and its session lives on.
  const items: JSX.Element[] = []
  for (const tb of p.tabs) {
    const active = tb.id === p.activeTab
    const layer = (node: JSX.Element) => items.push(<div key={'layer-' + tb.id} className="pane-layer" style={{display: active ? 'block' : 'none'}}>{node}</div>)
    if (tb.kind === 'new') {
      layer(<NewTabScreen hosts={p.hosts ?? []} groups={p.groups ?? []} tabs={p.tabs} onOpen={h => p.onOpenFromNewTab?.(tb.id, h)} onSelectTab={id => p.onSelectTab?.(id)} onLocal={p.onLocalFromNewTab ? () => p.onLocalFromNewTab!(tb.id) : undefined} />)
    } else if (tb.choose && hostOf(leaves(tb.root)[0].hostId)) {
      layer(<ProtocolScreen host={hostOf(leaves(tb.root)[0].hostId)!} onContinue={proto => p.onProtocol?.(tb.id, proto)} onClose={() => p.onCloseTab?.(tb.id)} />)
    } else if (tb.kind === 'settings') {
      layer(p.renderSettings?.() ?? <></>)
    } else if (tb.kind === 'server') {
      const h = hostOf(leaves(tb.root)[0].hostId)
      layer(h ? <ServerPanel host={h} visible={active} onAccess={p.onAccessHost ? () => p.onAccessHost!(h) : undefined} onShell={p.onShell} /> : <div className="side-empty">{t('This host no longer exists.')}</div>)
    } else if (tb.kind === 'vnc') {
      const h = hostOf(leaves(tb.root)[0].hostId)
      layer(h ? <Suspense fallback={<div className="side-empty">{t('Loading…')}</div>}><VncViewer host={h} visible={active} /></Suspense> : <div className="side-empty">{t('This host no longer exists.')}</div>)
    } else if (tb.kind === 'cluster') {
      const c = (p.clusters ?? []).find(x => 'kube:' + x.id === leaves(tb.root)[0].hostId)
      layer(c ? <ClusterPanel cluster={c} visible={active} onPodShell={p.onPodShell} /> : <div className="side-empty">{t('This cluster no longer exists.')}</div>)
    } else if (tb.kind === 'redisconn') {
      const c = (p.redisConns ?? []).find(x => 'redisconn:' + x.id === leaves(tb.root)[0].hostId)
      layer(c ? <RedisConnPanel conn={c} visible={active} /> : <div className="side-empty">{t('This connection no longer exists.')}</div>)
    } else if (tb.kind === 'sftp') {
      layer(<SftpBrowser main={tb.id === SFTP_TAB_ID} hostId={leaves(tb.root)[0].hostId} hostLabel={tb.sftpLabel ?? ''} nonce={tb.sftpNonce ?? 0} hosts={p.hosts} visible={active} />)
    } else {
      const {panes, dividers} = paneRects(tb.root)
      for (const l of leaves(tb.root)) items.push(pane(tb, l, panes.get(l.id)!, active))
      if (!tb.zoomPane) dividers.forEach((dv, k) => items.push(
        <div key={'div-' + tb.id + '-' + k} className={'divider-abs ' + dv.dir} aria-hidden="true"
          style={{left: dv.x + '%', top: dv.y + '%', width: dv.dir === 'row' ? undefined : dv.w + '%', height: dv.dir === 'col' ? undefined : dv.h + '%', display: active ? undefined : 'none'}} />))
    }
  }

  const front = p.tabs.find(x => x.id === p.activeTab)
  const onTerminal = !!front && (!front.kind || front.kind === 'terminal') && !front.choose
  return (
    <div className="panes" style={{display: p.activeTab ? 'block' : 'none', background: termTheme.background}}>
      {items}
      {onTerminal && p.background && <div className="term-bg" aria-hidden="true" data-testid="term-bg"
        style={{backgroundImage: `url("${p.background}")`, opacity: (p.backgroundOpacity ?? 15) / 100}} />}
      {p.assistant && <AssistantChat open={!!p.assistantOpen && onTerminal} withRobot={!!p.onOpenAssistant} character={p.character} onClose={() => p.onCloseAssistant?.()}>{p.assistant}</AssistantChat>}
      {onTerminal && p.onOpenAssistant && <AssistantMascot character={p.character} open={p.assistantOpen} onOpen={p.onOpenAssistant} onHide={p.onHideMascot} />}
    </div>
  )
}

/**
 * The chat with the assistant, as a speech bubble coming out of the robot in the corner of the terminal. It stays mounted
 * once opened (hidden while closed or while another kind of tab is in front), so the conversation is kept.
 */
function AssistantChat(p: {open: boolean; withRobot: boolean; character?: string; onClose(): void; children: JSX.Element}) {
  const t = useT()
  const [shown, setShown] = useState(p.open)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!p.open) return
    setShown(true)
    // the question box takes the keys at once, like turning to the robot to talk
    const id = requestAnimationFrame(() => box.current?.querySelector<HTMLTextAreaElement>('textarea')?.focus())
    return () => cancelAnimationFrame(id)
  }, [p.open])
  if (!shown) return null
  return (
    <div ref={box} className={'ai-chat' + (p.withRobot ? ' with-robot' : '')} role="dialog" aria-label={t('AI assistant')} data-testid="assistant-chat"
      style={{display: p.open ? undefined : 'none'}}
      onKeyDown={e => { if (e.key === 'Escape' && !e.defaultPrevented) { e.stopPropagation(); p.onClose() } }}>
      <div className="ai-chat-head">
        <MascotFigure character={characterOf(p.character ?? 'robot')} size={22} />
        <strong>{t('AI assistant')}</strong>
        <button className="icon ai-chat-close" aria-label={t('Close the AI assistant')} title={t('Close the AI assistant')} onClick={p.onClose}><IconClose size={13} /></button>
      </div>
      <div className="ai-chat-body">{p.children}</div>
    </div>
  )
}

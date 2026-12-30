import {DragEvent, FormEvent, MouseEvent as ReactMouseEvent, ReactNode, useCallback, useEffect, useMemo, useRef, useState} from 'react'
import {useT, type TFn} from '../i18n'
import {errMsg} from '../util'
import {useConfirm} from '../ui/Confirm'
import {useMinBusy} from '../ui/useMinBusy'
import {IconArrowUp, IconChevron, IconClose, IconPlus, IconEye, IconEyeOff, IconFile, IconFolder, IconHome, IconRefresh, IconSearch, IconPlay, IconOpenInTab, IconEdit, IconDownload, IconUpload, IconTrash, IconFolderPlus, IconShield, IconCheck} from '../ui/Icons'
import {PermissionsDialog} from './Permissions'
import {OpenWithList} from './OpenWithList'
import {breadcrumbs, formatBytes, formatDate, isAbsolutePath, isRoot, joinPath, kindOf, parentOf, validName} from './format'
import {byName, SortMenu, usePref, type SortOption} from '../ui/ListTools'
import type {OpenApp, RemoteEntry} from '../types'

type Sort = 'name' | 'name-desc' | 'size' | 'modified'
const SORT_IDS: Sort[] = ['name', 'name-desc', 'size', 'modified']
const sortOptions = (t: TFn): SortOption<Sort>[] => [{value: 'name', label: t('Name A–Z')}, {value: 'name-desc', label: t('Name Z–A')}, {value: 'size', label: t('Size (largest first)')}, {value: 'modified', label: t('Modified (newest first)')}]

/** What a pane needs from a file system: the Local pane backs it with this computer, the Remote pane with SFTP. */
export interface PaneFs {
  list(dir: string): Promise<RemoteEntry[]>
  mkdir(path: string): Promise<void>
  rename(from: string, to: string): Promise<void>
  remove(path: string, isDir: boolean): Promise<void>
  /** permission bits; absent: the menu has no Edit Permissions */
  chmod?(path: string, mode: number): Promise<void>
  /** open a file with the system's app for it */
  open?(e: RemoteEntry): Promise<void>
  /** open a file with the given app, or with one the user picks when none is given */
  openWith?(e: RemoteEntry, app?: string): Promise<void>
  /** the installed apps that can open the file (the system's own first); absent or empty: Open with… asks for an app */
  apps?(e: RemoteEntry): Promise<OpenApp[]>
  /** the files cannot be changed (a pod): the menu has no Rename, Delete, New Folder or Edit Permissions */
  readOnly?: boolean
  /** open a remote file and save it back to the server every time it is saved; absent: no such menu item */
  edit?(e: RemoteEntry): Promise<void>
  /** more menu items for what this kind of storage has (an S3 storage: share link, properties, versions, bucket) */
  extra?(entry: RemoteEntry | null, cwd: string): PaneAction[]
  /** the storage has no permission bits at all (S3): the menu has no Edit Permissions */
  noPermissions?: boolean
  /** the name of New Folder in this folder (an S3 storage makes a bucket at its top) */
  newFolderLabel?(cwd: string): string
}

/** One more item of a pane's menu. */
export interface PaneAction {key: string; label: string; icon: ReactNode; disabled?: boolean; onSelect(): void}

/** A menu item with its icon (every menu of the app gives each item one). */
function MenuItem({icon, children, className, disabled, onClick}: {icon: ReactNode; children: ReactNode; className?: string; disabled?: boolean; onClick(): void}) {
  return <button role="menuitem" className={className} disabled={disabled} onClick={onClick}><span className="ctx-menu-icon">{icon}</span><span className="ctx-menu-label">{children}</span></button>
}

export type Side = 'local' | 'remote'
export const DRAG_TYPE = 'application/x-vutty-entry'
/** One thing being moved: a file or a folder. */
export interface Item {path: string; name: string; is_dir: boolean}
/** Carried by a drag from one pane to the other: everything that was selected. */
export interface DragPayload {side: Side; items: Item[]}
export interface PaneState {cwd: string; selected: RemoteEntry[]}

interface Props {
  side: Side
  title: string
  icon: ReactNode
  /** null while there is nothing to browse yet (not connected) */
  fs: PaneFs | null
  startDir: string
  /** bump to re-read the current folder (after a transfer) */
  reloadKey: number
  showHiddenDefault: boolean
  /** buttons in the header, e.g. the transfer button */
  actions?: ReactNode
  onState(s: PaneState): void
  /** something from the other pane was dropped here */
  onDropEntry(p: DragPayload): void
  /** right-click: copy what is chosen to the folder open in the other pane */
  onCopyOut?(items: Item[]): void
  copyLabel?: string
  /** the menu's Close: leave this pane's host; absent, Close is greyed out */
  onClose?(): void
  /** the + next to the host name: pick another host */
  onAdd?(): void
  /** replaces the icon, name and buttons at the left of the header (the Remote pane puts its host tabs here) */
  lead?: ReactNode
}

const label = (t: TFn, s: Side) => (s === 'local' ? t('Local') : t('Remote'))

/**
 * One side of the SFTP screen: folder navigation, a table (name, date, size, kind), several selected rows at
 * once (Cmd/Ctrl-click, Shift-click, Cmd/Ctrl+A), new folder / rename / delete, and drag and drop of the
 * selection to the other side. It knows nothing about SSH.
 */
export function FilePane({side, title, icon, fs, startDir, reloadKey, showHiddenDefault, actions, onState, onDropEntry, onCopyOut, onClose, onAdd, lead, copyLabel}: Props) {
  const t = useT()
  const SORTS = sortOptions(t)
  const confirm = useConfirm()
  const alive = useRef(true)
  const cwdRef = useRef('')
  const [cwd, setCwd] = useState('')
  const [pathText, setPathText] = useState('')
  const [entries, setEntries] = useState<RemoteEntry[]>([])
  const [selected, setSelected] = useState<string[]>([])
  const [anchor, setAnchor] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [hidden, setHidden] = useState(showHiddenDefault)
  const [over, setOver] = useState(false)
  const [menu, setMenu] = useState<{x: number; y: number; right?: boolean; apps?: {entry: RemoteEntry; list: OpenApp[]}} | null>(null)
  const [filtering, setFiltering] = useState(false)
  const [filter, setFilter] = useState('')
  const [sort, setSort] = usePref<Sort>('vutty.sftp.sort', SORT_IDS, 'name')
  const [perms, setPerms] = useState<RemoteEntry | null>(null)
  const [naming, setNaming] = useState<{mode: 'mkdir' | 'rename'; value: string; err: string} | null>(null)

  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])

  const load = useCallback(async (dir: string) => {
    if (!fs) return
    setLoading(true)
    setError('')
    try {
      const list = await fs.list(dir)
      if (!alive.current) return
      setEntries(list ?? [])
      setCwd(dir)
      cwdRef.current = dir
      setPathText(dir)
      setSelected([])
      setAnchor('')
    } catch (e) {
      if (alive.current) { setError(errMsg(e)); setPathText(cwdRef.current) }
    } finally {
      if (alive.current) setLoading(false)
    }
  }, [fs])

  useEffect(() => { if (fs && startDir) void load(startDir) }, [fs, startDir, load])
  useEffect(() => { if (reloadKey > 0 && cwdRef.current) void load(cwdRef.current) }, [reloadKey, load])

  const needle = filter.trim().toLowerCase()
  const shown = useMemo(() => {
    const list = (hidden ? entries : entries.filter(e => !e.name.startsWith('.'))).filter(e => !needle || e.name.toLowerCase().includes(needle))
    const when = (e: RemoteEntry) => Date.parse(e.mod_time) || 0
    // folders stay first, whatever the order
    return [...list].sort((a, b) => Number(b.is_dir) - Number(a.is_dir) ||
      (sort === 'name-desc' ? byName(b.name, a.name) : sort === 'size' ? b.size - a.size || byName(a.name, b.name) : sort === 'modified' ? when(b) - when(a) || byName(a.name, b.name) : byName(a.name, b.name)))
  }, [entries, hidden, needle, sort])
  const chosen = useMemo(() => entries.filter(e => selected.includes(e.path)), [entries, selected])
  const sel = chosen.length === 1 ? chosen[0] : null // rename needs exactly one
  useEffect(() => { onState({cwd, selected: chosen}) }, [cwd, chosen, onState])

  const ready = !!fs && !!cwd
  const spinning = useMinBusy(loading)
  const guard = async (fn: () => Promise<void>) => {
    setError('')
    try { await fn() } catch (e) { setError(errMsg(e)) }
  }

  const remove = (list: RemoteEntry[]) => guard(async () => {
    const question = list.length > 1 ? t('Delete these {n} items (folders with everything in them)? This cannot be undone.', {n: list.length})
      : list[0].is_dir ? t('Delete the folder "{name}" and everything in it? This cannot be undone.', {name: list[0].name}) : t('Delete "{name}"? This cannot be undone.', {name: list[0].name})
    if (!(await confirm(question, {confirmLabel: t('Delete'), danger: true}))) return
    try {
      for (const e of list) await fs!.remove(e.path, e.is_dir)
    } finally {
      await load(cwd) // some may have gone even when one failed
    }
  })

  /** click selects one; Cmd/Ctrl-click adds or removes one; Shift-click selects the range from the last click */
  const pick = (e: RemoteEntry, ev: ReactMouseEvent) => {
    if (ev.metaKey || ev.ctrlKey) {
      setSelected(s => (s.includes(e.path) ? s.filter(x => x !== e.path) : [...s, e.path]))
      setAnchor(e.path)
    } else if (ev.shiftKey && anchor) {
      const a = shown.findIndex(x => x.path === anchor), b = shown.findIndex(x => x.path === e.path)
      if (a >= 0 && b >= 0) setSelected(shown.slice(Math.min(a, b), Math.max(a, b) + 1).map(x => x.path))
    } else {
      setSelected([e.path])
      setAnchor(e.path)
    }
  }
  // the right-click menu closes on any click elsewhere, Escape, scrolling or a resize
  useEffect(() => {
    if (!menu) return
    const off = () => setMenu(null)
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') off() }
    window.addEventListener('mousedown', off)
    window.addEventListener('resize', off)
    window.addEventListener('keydown', key)
    return () => { window.removeEventListener('mousedown', off); window.removeEventListener('resize', off); window.removeEventListener('keydown', key) }
  }, [menu])
  const openMenu = (ev: ReactMouseEvent, entry: RemoteEntry | null) => {
    ev.preventDefault()
    ev.stopPropagation()
    if (!ready) return
    if (entry && !selected.includes(entry.path)) { setSelected([entry.path]); setAnchor(entry.path) }
    setMenu({x: Math.min(ev.clientX, window.innerWidth - 230), y: Math.min(ev.clientY, window.innerHeight - 420)})
  }
  /** the Actions button: the same menu as a right-click, hanging under the button */
  const toggleActions = (ev: ReactMouseEvent<HTMLButtonElement>) => {
    if (menu) return setMenu(null)
    const r = ev.currentTarget.getBoundingClientRect()
    setMenu({x: Math.max(8, window.innerWidth - r.right), y: r.bottom + 4, right: true})
  }
  const act = (fn: () => void | Promise<void>) => { setMenu(null); void guard(async () => { await fn() }) }
  // Open with…: the menu turns into the apps that can open the file; with none to offer (or no way to ask) it asks for one
  const chooseApp = (e: RemoteEntry) => void guard(async () => {
    const list = (await fs?.apps?.(e)) ?? []
    if (list.length === 0) { setMenu(null); await fs!.openWith!(e); return }
    setMenu(m => m && {...m, y: Math.max(8, Math.min(m.y, window.innerHeight - (list.length + 4) * 32 - 16)), apps: {entry: e, list}})
  })
  const openEntry = (e: RemoteEntry) => (e.is_dir ? load(e.path) : fs?.open ? fs.open(e) : Promise.resolve())
  const selectAll = () => setSelected(shown.map(e => e.path))

  const submitName = (ev: FormEvent) => {
    ev.preventDefault()
    if (!naming) return
    const bad = validName(naming.value, cwd)
    if (bad) return setNaming({...naming, err: bad})
    const name = naming.value.trim()
    void guard(async () => {
      if (naming.mode === 'mkdir') await fs!.mkdir(joinPath(cwd, name))
      else if (sel) await fs!.rename(sel.path, joinPath(parentOf(sel.path), name))
      setNaming(null)
      await load(cwd)
    })
  }

  const goPath = (ev: FormEvent) => {
    ev.preventDefault()
    const p = pathText.trim() || '/'
    void load(isAbsolutePath(p) ? p : joinPath(cwd, p))
  }

  const dragStart = (e: DragEvent, entry: RemoteEntry) => {
    // dragging a selected row moves the whole selection; dragging another row moves just that one
    const group = selected.includes(entry.path) ? chosen : [entry]
    if (!selected.includes(entry.path)) setSelected([entry.path])
    const payload: DragPayload = {side, items: group.map(x => ({path: x.path, name: x.name, is_dir: x.is_dir}))}
    e.dataTransfer.setData(DRAG_TYPE, JSON.stringify(payload))
    e.dataTransfer.effectAllowed = 'copy'
  }
  const accepts = (e: DragEvent) => Array.from(e.dataTransfer.types ?? []).includes(DRAG_TYPE)
  const dragOver = (e: DragEvent) => {
    if (!ready || !accepts(e)) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'copy'
    setOver(true)
  }
  const drop = (e: DragEvent) => {
    setOver(false)
    if (!ready || !accepts(e)) return
    e.preventDefault()
    try {
      const p = JSON.parse(e.dataTransfer.getData(DRAG_TYPE)) as DragPayload
      if (p.side !== side && p.items?.length) onDropEntry(p) // dropping onto the pane it came from does nothing
    } catch { /* not ours */ }
  }

  return (
    <section className={'fpane' + (over ? ' drop-target' : '')} aria-label={label(t, side)}>
      <div className={'fpane-head' + (filtering ? ' filtering' : '')}>
        {lead ?? <>
          <span className="fpane-icon">{icon}</span>
          <b className="fpane-title">{title}</b>
          {onClose && <button className="icon ghost fpane-x" aria-label={t('Change host')} title={t('Disconnect and pick another host')} onClick={onClose}><IconClose size={13} /></button>}
          {onAdd && <button className="icon ghost fpane-x" aria-label={t('Add host')} title={t('Connect to another host')} onClick={onAdd}><IconPlus size={14} /></button>}
        </>}
        <span className="spacer" />
        {actions}
        {filtering && <input className="fpane-filter" aria-label={t('{side} filter', {side: label(t, side)})} autoFocus placeholder={t('Filter')} value={filter} onChange={e => setFilter(e.target.value)}
          onKeyDown={ev => { if (ev.key === 'Escape') { setFilter(''); setFiltering(false) } }} />}
        <SortMenu value={sort} options={SORTS} onChange={setSort} />
        <button aria-label={t('Filter')} aria-pressed={filtering} className={filtering ? 'on' : ''} onClick={() => { setFiltering(f => !f); setFilter('') }}><IconSearch size={15} /> {t('Filter')}</button>
        <button aria-label={t('Actions')} aria-haspopup="menu" aria-expanded={!!menu?.right} disabled={!ready} onMouseDown={ev => ev.stopPropagation()} onClick={toggleActions}>{t('Actions')} <IconChevron size={12} /></button>
        <button className="icon" aria-label={hidden ? t('Hide hidden files') : t('Show hidden files')} aria-pressed={hidden} title={hidden ? t('Hide hidden files') : t('Show hidden files')} onClick={() => setHidden(h => !h)}>
          {hidden ? <IconEye size={16} /> : <IconEyeOff size={16} />}
        </button>
      </div>

      <div className="sftp-bar">
        <button className="icon" aria-label={t('Up one folder')} disabled={!ready || isRoot(cwd)} onClick={() => load(parentOf(cwd))}><IconArrowUp size={16} /></button>
        <button className="icon" aria-label={t('Home folder')} disabled={!ready} onClick={() => load(startDir)} title={t('Home')}><IconHome size={16} /></button>
        <button className="icon" aria-label={t('Refresh')} aria-busy={spinning} disabled={!ready} onClick={() => load(cwd)}><IconRefresh size={16} /></button>
        <form className="sftp-path" onSubmit={goPath}>
          <input aria-label={t('{side} path', {side: label(t, side)})} value={pathText} onChange={e => setPathText(e.target.value)} disabled={!ready} spellCheck={false} />
        </form>
      </div>

      <nav className="sftp-crumbs" aria-label={t('{side} folder path', {side: label(t, side)})}>
        {ready && breadcrumbs(cwd).map((c, i, all) => (
          <span key={c.path}>
            {i > 0 && <IconChevron size={12} />}
            {i === all.length - 1 ? <b>{c.name}</b> : <button className="link" onClick={() => load(c.path)}>{c.name}</button>}
          </span>
        ))}
        {chosen.length > 1 && <span className="sel-count" role="status">{t('{n} selected', {n: chosen.length})}</span>}
      </nav>

      {naming && (
        <form className="sftp-name" onSubmit={submitName}>
          <input aria-label={t('Name')} autoFocus value={naming.value} placeholder={naming.mode === 'mkdir' ? t('New folder name') : t('New name')}
            onChange={e => setNaming({...naming, value: e.target.value, err: ''})} />
          <button className="primary" type="submit">{naming.mode === 'mkdir' ? t('Create') : t('Rename')}</button>
          <button type="button" onClick={() => setNaming(null)}>{t('Cancel')}</button>
          {naming.err && <span className="error" role="alert">{naming.err}</span>}
        </form>
      )}

      <div className="sftp-table" role="table" aria-label={t('{side} files', {side: label(t, side)})} aria-multiselectable="true" aria-busy={loading}
        onDragOver={dragOver} onDragLeave={() => setOver(false)} onDrop={drop} onContextMenu={ev => openMenu(ev, null)}
        onKeyDown={ev => { if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 'a') { ev.preventDefault(); selectAll() } }}>
        <div className="sftp-row head" role="row">
          <span role="columnheader">{t('Name')}</span><span role="columnheader">{t('Date Modified')}</span><span role="columnheader">{t('Size')}</span><span role="columnheader">{t('Kind')}</span>
        </div>
        {shown.map(e => (
          <div key={e.path} role="row" tabIndex={0} draggable aria-selected={selected.includes(e.path)} className={'sftp-row' + (selected.includes(e.path) ? ' selected' : '')}
            onClick={ev => pick(e, ev)} onDragStart={ev => dragStart(ev, e)} onContextMenu={ev => openMenu(ev, e)}
            onDoubleClick={() => e.is_dir && load(e.path)} onKeyDown={ev => ev.key === 'Enter' && e.is_dir && load(e.path)}>
            <span role="cell" className="name">{e.is_dir ? <IconFolder size={16} /> : <IconFile size={16} />}<span>{e.name}</span>{e.is_link && <small className="muted"> {t('→ link')}</small>}</span>
            <span role="cell" className="muted">{formatDate(e.mod_time)}</span>
            <span role="cell" className="muted">{e.is_dir ? '--' : formatBytes(e.size)}</span>
            <span role="cell" className="muted">{kindOf(e)}{e.class && e.class !== 'STANDARD' ? ' · ' + e.class : ''}</span>
          </div>
        ))}
        {ready && !loading && shown.length === 0 && !error && <div className="empty-hint">{t('This folder is empty.')}</div>}
      </div>
      {error && <div className="sftp-error error" role="alert">{error}</div>}
      {menu && (() => {
        const targets = chosen
        const one = targets.length === 1
        const entry = one ? targets[0] : null
        const none = targets.length === 0
        const ro = !!fs?.readOnly
        const extra = fs?.extra?.(entry, cwd) ?? []
        return (
          <div className="ctx-menu" role="menu" aria-label={menu.right ? t('Actions') : none ? t('Folder menu') : t('File menu')} style={menu.right ? {right: menu.x, top: menu.y} : {left: menu.x, top: menu.y}}
            onMouseDown={ev => ev.stopPropagation()} onContextMenu={ev => ev.preventDefault()}>
            {menu.apps ? (
              <OpenWithList apps={menu.apps.list} t={t} onBack={() => setMenu(m => m && {...m, apps: undefined})}
                onPick={app => act(() => fs!.openWith!(menu.apps!.entry, app.path))} onOther={() => act(() => fs!.openWith!(menu.apps!.entry))} />
            ) : <>
            <MenuItem icon={<IconPlay size={14} />} disabled={!entry || (!entry.is_dir && !fs?.open)} onClick={() => act(() => openEntry(entry!))}>{t('Open')}</MenuItem>
            <MenuItem icon={<IconOpenInTab size={14} />} disabled={!entry || entry.is_dir || !fs?.openWith} onClick={() => chooseApp(entry!)}>{t('Open with…')}</MenuItem>
            {fs?.edit && !ro && <MenuItem icon={<IconUpload size={14} />} disabled={!entry || entry.is_dir} onClick={() => act(() => fs.edit!(entry!))}>{t('Edit and save back')}</MenuItem>}
            <MenuItem icon={<IconDownload size={14} />} disabled={none || !onCopyOut} onClick={() => { setMenu(null); onCopyOut?.(targets.map(x => ({path: x.path, name: x.name, is_dir: x.is_dir}))) }}>{copyLabel ?? t('Copy to target directory')}</MenuItem>
            {!ro && <MenuItem icon={<IconEdit size={14} />} disabled={!entry} onClick={() => { setMenu(null); setNaming({mode: 'rename', value: entry!.name, err: ''}) }}>{t('Rename')}</MenuItem>}
            {!ro && <><div className="ctx-menu-sep" role="separator" /><MenuItem icon={<IconTrash size={14} />} className="danger-item" disabled={none} onClick={() => { setMenu(null); void remove(targets) }}>{t('Delete')}</MenuItem></>}
            {extra.length > 0 && <div className="ctx-menu-sep" role="separator" />}
            {extra.map(a => <MenuItem key={a.key} icon={a.icon} disabled={a.disabled} onClick={() => { setMenu(null); a.onSelect() }}>{a.label}</MenuItem>)}
            <div className="ctx-menu-sep" role="separator" />
            <MenuItem icon={<IconRefresh size={14} />} onClick={() => act(() => load(cwd))}>{t('Refresh')}</MenuItem>
            {!ro && <MenuItem icon={<IconFolderPlus size={14} />} onClick={() => { setMenu(null); setNaming({mode: 'mkdir', value: '', err: ''}) }}>{fs?.newFolderLabel?.(cwd) ?? t('New Folder')}</MenuItem>}
            <MenuItem icon={hidden ? <IconEyeOff size={14} /> : <IconEye size={14} />} onClick={() => { setMenu(null); setHidden(h => !h) }}>{hidden ? t('Hide Hidden Files') : t('Show Hidden Files')}</MenuItem>
            {!ro && !fs?.noPermissions && <MenuItem icon={<IconShield size={14} />} disabled={!entry || !fs?.chmod} onClick={() => { setMenu(null); setPerms(entry) }}>{t('Edit Permissions')}</MenuItem>}
            <MenuItem icon={<IconCheck size={14} />} disabled={shown.length === 0} onClick={() => { setMenu(null); selectAll() }}>{t('Select All')}</MenuItem>
            <div className="ctx-menu-sep" role="separator" />
            <MenuItem icon={<IconClose size={14} />} className="danger-item" disabled={!onClose} onClick={() => { setMenu(null); onClose?.() }}>{t('Close')}</MenuItem>
            </>}
          </div>
        )
      })()}
      {perms && fs?.chmod && (
        <PermissionsDialog name={perms.name} mode={perms.mode} onClose={() => setPerms(null)}
          onSave={async m => { await fs.chmod!(perms.path, m); await load(cwd) }} />
      )}
    </section>
  )
}

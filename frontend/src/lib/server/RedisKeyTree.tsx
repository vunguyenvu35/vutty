import {useMemo, useRef, useState} from 'react'
import type {PointerEvent as ReactPointerEvent, ReactNode} from 'react'
import {useT} from '../i18n'
import {FilterInput} from './shared'
import {IconChevron, IconFolder, IconKey} from '../ui/Icons'
import type {RedisKeyRow} from '../types'

export type TreeNode = {
  name: string
  path: string
  isKey: boolean
  type?: string
  count: number
  children: Map<string, TreeNode>
}

/** Groups keys by ':' the way Redis Commander's sidebar does: each segment becomes a folder, a key that is itself a
 * prefix of other keys (rare, but Redis allows it) is both a folder and an openable leaf. */
export function buildKeyTree(rows: Pick<RedisKeyRow, 'key' | 'type'>[]): TreeNode {
  const root: TreeNode = {name: '', path: '', isKey: false, count: 0, children: new Map()}
  for (const r of rows) {
    const segs = r.key.split(':').filter(s => s !== '')
    let node = root
    let path = ''
    for (const seg of segs) {
      path = path ? path + ':' + seg : seg
      let child = node.children.get(seg)
      if (!child) { child = {name: seg, path, isKey: false, count: 0, children: new Map()}; node.children.set(seg, child) }
      node = child
    }
    node.isKey = true
    node.type = r.type
  }
  const countOf = (n: TreeNode): number => {
    n.count = (n.isKey ? 1 : 0) + [...n.children.values()].reduce((sum, c) => sum + countOf(c), 0)
    return n.count
  }
  countOf(root)
  return root
}

function sortedChildren(n: TreeNode): TreeNode[] {
  return [...n.children.values()].sort((a, b) => a.name.localeCompare(b.name))
}

/** Keeps only the branches that match q (by name or full path), plus every ancestor needed to reach them, so a
 * search narrows the tree the way a file-explorer's filter does; counts stay the subtree's real, unfiltered count.
 * A node matches by its full path only where the match reaches into its own segment: "fe:recruiter:x" matches the key
 * x, not every node under fe, and "fe" alone still matches just the fe folder. */
function pruneTree(node: TreeNode, q: string, parentPath = ''): TreeNode | null {
  const path = node.path.toLowerCase()
  const selfMatch = node.path !== '' && (node.name.toLowerCase().includes(q) || (path.includes(q) && !parentPath.toLowerCase().includes(q)))
  const kept: TreeNode[] = []
  for (const c of node.children.values()) {
    const p = pruneTree(c, q, node.path)
    if (p) kept.push(p)
  }
  if (!selfMatch && kept.length === 0 && node.path !== '') return null
  return {...node, children: new Map(kept.map(k => [k.name, k]))}
}

/** Every path with children in n, so a search result can be shown fully expanded regardless of what the user had
 * manually opened or closed before searching. */
function allBranchPaths(n: TreeNode, out: Set<string> = new Set()): Set<string> {
  for (const c of n.children.values()) { if (c.children.size > 0) out.add(c.path); allBranchPaths(c, out) }
  return out
}

/** what a right-click on a tree row is about: a key, a folder (a prefix with keys under it), or both at once */
export type TreeTarget = {path: string; isKey: boolean; isFolder: boolean; isOpen: boolean; toggle(): void}
type TreeContext = (at: {x: number; y: number}, target: TreeTarget) => void

function Row({node, depth, expanded, onToggle, selected, onSelectPrefix, onOpenKey, onContext, menuFor}: {
  onContext?: TreeContext
  menuFor?: string
  node: TreeNode
  depth: number
  expanded: Set<string>
  onToggle(path: string): void
  selected: string
  onSelectPrefix(prefix: string): void
  onOpenKey(key: string): void
}) {
  const t = useT()
  const hasChildren = node.children.size > 0
  const isOpen = expanded.has(node.path)
  const isSelected = node.path === selected
  const primary = () => { if (node.isKey) onOpenKey(node.path); else { onSelectPrefix(node.path); onToggle(node.path) } }
  return (
    <div>
      <div className={'sp-tree-row' + (isSelected ? ' on' : '') + (menuFor === node.path ? ' ctx' : '')} style={{paddingLeft: 4 + depth * 14}} onClick={primary}
        onContextMenu={onContext && (e => {
          e.preventDefault()
          e.stopPropagation()
          onContext({x: e.clientX, y: e.clientY}, {path: node.path, isKey: node.isKey, isFolder: hasChildren || !node.isKey, isOpen, toggle: () => onToggle(node.path)})
        })}>
        {hasChildren ? (
          <button type="button" className={'sp-tree-twisty' + (isOpen ? ' open' : '')} aria-label={isOpen ? t('Collapse') : t('Expand')} aria-expanded={isOpen} onClick={e => { e.stopPropagation(); onToggle(node.path) }}>
            <IconChevron size={11} />
          </button>
        ) : <span className="sp-tree-twisty" aria-hidden="true" />}
        <button type="button" className={'sp-tree-name' + (node.isKey ? ' is-key' : ' is-folder')} onClick={e => { e.stopPropagation(); primary() }} title={node.isKey ? t('Open the value of {key}', {key: node.path}) : node.path}>
          {node.isKey ? <IconKey size={13} /> : <IconFolder size={13} />}
          <span className="sp-tree-label">{node.name}</span>
        </button>
        {node.isKey && !hasChildren && node.type && <span className="sp-tree-type">{node.type}</span>}
        {(hasChildren || !node.isKey) && <span className="sp-tree-count">{node.count}</span>}
      </div>
      {hasChildren && isOpen && sortedChildren(node).map(c => (
        <Row key={c.path} node={c} depth={depth + 1} expanded={expanded} onToggle={onToggle} selected={selected} onSelectPrefix={onSelectPrefix} onOpenKey={onOpenKey} onContext={onContext} menuFor={menuFor} />
      ))}
    </div>
  )
}

/** The left-hand key-prefix tree of the Keys view: a navigation aid that narrows the flat table on the right to a
 * prefix (reusing its own SCAN MATCH filter), the same role a folder tree plays beside a file list. Built from
 * whatever of the keyspace has been scanned so far (loaded separately, in the background, from the table's own page). */
export function RedisKeyTree({rows, loading, truncated, selected, onSelectPrefix, onOpenKey, onContext, menuFor}: {
  onContext?: TreeContext
  /** the path whose right-click menu is open, drawn highlighted */
  menuFor?: string
  rows: RedisKeyRow[]
  loading: boolean
  truncated: boolean
  selected: string
  onSelectPrefix(prefix: string): void
  onOpenKey(key: string): void
}) {
  const t = useT()
  const root = useMemo(() => buildKeyTree(rows), [rows])
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const toggle = (path: string) => setExpanded(s => { const n = new Set(s); n.has(path) ? n.delete(path) : n.add(path); return n })
  const [query, setQuery] = useState('')
  const q = query.trim().toLowerCase()
  const shown = useMemo(() => (q ? (pruneTree(root, q) ?? {...root, children: new Map()}) : root), [root, q])
  // while searching, show every branch that survived pruning fully open, regardless of what was manually toggled
  const effectiveExpanded = useMemo(() => (q ? allBranchPaths(shown) : expanded), [q, shown, expanded])

  return (
    <nav className="sp-tree" aria-label={t('Key prefixes')}>
      <FilterInput className="sp-tree-search" label={t('Search the key tree')} placeholder={t('Search…')} value={query} onChange={setQuery} />
      <div className={'sp-tree-row sp-tree-root' + (selected === '' ? ' on' : '')}>
        <button type="button" className="sp-tree-name" onClick={() => onSelectPrefix('')}>{t('All keys')}</button>
        <span className="sp-tree-count">{root.count}</span>
      </div>
      {rows.length === 0 && loading && <div className="sp-note sp-tree-note">{t('Loading…')}</div>}
      {q && sortedChildren(shown).length === 0 && <div className="sp-note sp-tree-note">
        {truncated ? t('Not among the first {n} keys the tree holds: the search above the table looks through the whole database.', {n: rows.length}) : t('No prefix matches.')}
      </div>}
      {sortedChildren(shown).map(c => (
        <Row key={c.path} node={c} depth={0} expanded={effectiveExpanded} onToggle={toggle} selected={selected} onSelectPrefix={onSelectPrefix} onOpenKey={onOpenKey} onContext={onContext} menuFor={menuFor} />
      ))}
      {truncated && <div className="sp-note sp-tree-note">{t('Showing the first {n} keys in the tree.', {n: rows.length})}</div>}
    </nav>
  )
}

export const TREE_DEFAULT = 240
const TREE_MIN = 160
const TREE_MAX = 720
const TREE_KEY = 'vutty.redis.treeWidth'

function readTreeWidth(): number {
  try {
    const v = Number(localStorage.getItem(TREE_KEY))
    return v >= TREE_MIN && v <= TREE_MAX ? v : TREE_DEFAULT
  } catch { return TREE_DEFAULT }
}

/**
 * The key tree's column, with a handle on its right edge to make it wider or narrower: drag it, or focus it and use the
 * arrow keys (Shift for bigger steps); a double-click or Home puts it back. The width is remembered, and it never takes
 * more than 60% of the room, so the table stays usable.
 */
export function TreePane({children}: {children: ReactNode}) {
  const t = useT()
  const [width, setWidth] = useState(readTreeWidth)
  const [dragging, setDragging] = useState(false)
  const pane = useRef<HTMLDivElement>(null)
  const drag = useRef<{x: number; w: number} | null>(null)
  const clamp = (v: number) => {
    const room = pane.current?.parentElement?.clientWidth || 0
    const max = room > 0 ? Math.max(TREE_MIN, Math.min(TREE_MAX, room * 0.6)) : TREE_MAX
    return Math.round(Math.max(TREE_MIN, Math.min(max, v)))
  }
  const commit = (w: number) => {
    const c = clamp(w)
    setWidth(c)
    try { localStorage.setItem(TREE_KEY, String(c)) } catch { /* not remembered */ }
  }
  const at = (e: ReactPointerEvent) => clamp(drag.current!.w + (e.clientX - drag.current!.x))
  const end = (e: ReactPointerEvent) => {
    if (!drag.current) return
    const w = at(e)
    drag.current = null
    setDragging(false)
    commit(w)
  }
  return (
    <div ref={pane} className={'sp-tree-pane' + (dragging ? ' resizing' : '')} style={{width}}>
      {children}
      <div role="separator" aria-orientation="vertical" aria-label={t('Resize the key tree')} tabIndex={0}
        aria-valuemin={TREE_MIN} aria-valuemax={TREE_MAX} aria-valuenow={width}
        className="sp-tree-resizer" title={t('Drag to resize; double-click to reset')}
        onPointerDown={e => { e.preventDefault(); e.currentTarget.setPointerCapture?.(e.pointerId); drag.current = {x: e.clientX, w: width}; setDragging(true) }}
        onPointerMove={e => { if (drag.current) setWidth(at(e)) }}
        onPointerUp={end} onPointerCancel={end}
        onDoubleClick={() => commit(TREE_DEFAULT)}
        onKeyDown={e => {
          const step = e.shiftKey ? 64 : 16
          if (e.key === 'ArrowRight') { e.preventDefault(); commit(width + step) }
          else if (e.key === 'ArrowLeft') { e.preventDefault(); commit(width - step) }
          else if (e.key === 'Home') { e.preventDefault(); commit(TREE_DEFAULT) }
        }} />
    </div>
  )
}

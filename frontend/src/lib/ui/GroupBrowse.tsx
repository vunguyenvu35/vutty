import {useMemo, useState, type DragEvent} from 'react'
import {useT} from '../i18n'
import {groupAndBelow} from '../hosts/tree'
import {IconChevron, IconEdit, IconFolder, IconTrash} from './Icons'
import {byName} from './ListTools'
import type {Group} from '../types'

/** a record of a page that can be put in one of that page's groups */
interface InGroup { id: string; group_id?: string }

/**
 * Walking the groups of one page (Kubernetes, Redis, S3), as on the Hosts page: the root lists every record, inside a group
 * the records of that group; a search looks everywhere. Records are moved by dropping their card on a group card or on the
 * root of the path. `dragType` keeps the cards of one page from being dropped on another.
 */
export function useGroupBrowse<T extends InGroup>(o: {groups: Group[]; items: T[]; filtering: boolean; descending: boolean; dragType: string; onMove?(x: T, groupId: string): void}) {
  const [groupId, setGroupId] = useState('')
  const [dropOn, setDropOn] = useState<string | null>(null) // the group ('' is the root) a card is dragged over
  const groupIds = useMemo(() => new Set(o.groups.map(g => g.id)), [o.groups])
  // a group whose id vanished (deleted elsewhere) falls back to the root
  const current = groupId && groupIds.has(groupId) ? groupId : ''
  const parentOf = (g: Group) => (g.parent_id && groupIds.has(g.parent_id) ? g.parent_id : '')
  const subgroups = o.groups.filter(g => parentOf(g) === current).sort((a, b) => (o.descending ? byName(b.name, a.name) : byName(a.name, b.name)))
  const trail: Group[] = []
  for (let id = current, n = 0; id && n < 16; n++) {
    const g = o.groups.find(x => x.id === id)
    if (!g) break
    trail.unshift(g)
    id = parentOf(g)
  }
  return {
    current, open: setGroupId, subgroups, trail, dropOn,
    groupName: (id?: string) => o.groups.find(g => g.id === id)?.name,
    /** the records shown: all of them at the root or during a search, otherwise those of the open group */
    visible: (shown: T[]) => (o.filtering || current === '' ? shown : shown.filter(x => x.group_id === current)),
    /** how many records are in the group or below it */
    count: (g: Group) => { const ids = groupAndBelow(o.groups, g.id); return o.items.filter(x => x.group_id && ids.has(x.group_id)).length },
    /** props of a card that can be dragged into a group */
    drag: (x: T) => o.onMove ? {draggable: true, onDragStart: (e: DragEvent) => { e.dataTransfer.setData(o.dragType, x.id); e.dataTransfer.effectAllowed = 'move' }} : {},
    /** props of a drop target: a card dragged over turns it on, dropping it moves the record */
    target: (gid: string) => ({
      onDragOver: (e: DragEvent) => { if (o.onMove && Array.from(e.dataTransfer.types).includes(o.dragType)) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; setDropOn(gid) } },
      onDragLeave: () => setDropOn(d => (d === gid ? null : d)),
      onDrop: (e: DragEvent) => {
        setDropOn(null)
        const x = o.items.find(i => i.id === e.dataTransfer.getData(o.dragType))
        if (!x || !o.onMove) return
        e.preventDefault()
        if ((x.group_id || '') !== gid) o.onMove(x, gid)
      },
    }),
  }
}

type Browse = Pick<ReturnType<typeof useGroupBrowse<InGroup>>, 'current' | 'open' | 'subgroups' | 'trail' | 'dropOn' | 'count' | 'target'>

/** The path to the open group, with the root first (`rootLabel`, e.g. "All clusters"). Nothing at the root or during a search. */
export function GroupCrumbs({b, rootLabel, filtering}: {b: Browse; rootLabel: string; filtering: boolean}) {
  const t = useT()
  if (filtering || !b.current) return null
  return (
    <nav className="crumbs" aria-label={t('Group path')}>
      <button className={'link' + (b.dropOn === '' ? ' drop-over' : '')} onClick={() => b.open('')} {...b.target('')}>{rootLabel}</button>
      {b.trail.map((g, i) => (
        <span key={g.id}><IconChevron size={12} /> {i === b.trail.length - 1 ? <b>{g.name}</b> : <button className="link" onClick={() => b.open(g.id)}>{g.name}</button>}</span>
      ))}
    </nav>
  )
}

/** The cards of the groups inside the open one; `countLabel` says how many records a group holds. */
export function GroupCards({b, filtering, list, countLabel, onEdit, onDelete}: {b: Browse; filtering: boolean; list: boolean; countLabel(n: number): string; onEdit(g: Group): void; onDelete(g: Group): void}) {
  const t = useT()
  if (filtering || b.subgroups.length === 0) return null
  return (
    <>
      <h3 className="sec-title">{t('Groups')}</h3>
      <div className={'cards' + (list ? ' as-list' : '')}>
        {b.subgroups.map(g => (
          <div key={g.id} className={'group card' + (b.dropOn === g.id ? ' drop-over' : '')} role="button" tabIndex={0} aria-label={t('Open group {name}', {name: g.name})} {...b.target(g.id)}
            onClick={() => b.open(g.id)} onKeyDown={e => e.key === 'Enter' && b.open(g.id)}>
            <span className="tile group-tile" style={g.color ? {background: g.color} : undefined}><IconFolder size={20} /></span>
            <div className="meta">
              <div className="label">{g.name}</div>
              <div className="addr">{countLabel(b.count(g))}</div>
            </div>
            <div className="actions" onClick={e => e.stopPropagation()}>
              <button className="icon ghost" aria-label={t('Edit group {name}', {name: g.name})} onClick={() => onEdit(g)}><IconEdit size={14} /></button>
              <button className="icon ghost danger" aria-label={t('Delete group {name}', {name: g.name})} onClick={() => onDelete(g)}><IconTrash size={14} /></button>
            </div>
          </div>
        ))}
      </div>
    </>
  )
}

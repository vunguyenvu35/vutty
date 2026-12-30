import {useMemo, useState} from 'react'
import {envClass, envRank} from '../util'
import {useT, useTn} from '../i18n'
import {GroupCards, GroupCrumbs, useGroupBrowse} from '../ui/GroupBrowse'
import {IconDatabase, IconEdit, IconFolderPlus, IconPlay, IconPlus, IconTrash} from '../ui/Icons'
import {byName, ListToolbar, usePref, VIEWS, type SortOption} from '../ui/ListTools'
import type {Group, RedisConn} from '../types'

type Sort = 'name' | 'name-desc' | 'env'
const SORT_VALUES: Sort[] = ['name', 'name-desc', 'env']

interface Props {
  conns: RedisConn[]
  groups: Group[]
  onNew(): void
  onOpen(c: RedisConn): void
  onEdit(c: RedisConn): void
  /** the groups of this page (each page has its own) */
  onNewGroup(): void
  onEditGroup(g: Group): void
  onDeleteGroup(g: Group): void
  /** a card was dropped on a group (groupId '' is out of every group) */
  onMove?(c: RedisConn, groupId: string): void
  onDelete(c: RedisConn): void
}

/**
 * Redis connections: a standalone Redis, or Redis Cluster, reached directly by address with no SSH host in between (for a
 * managed or cloud Redis). One card for each; Open shows it in a tab of its own. The password, if any, is kept encrypted
 * in the vault and is never shown again.
 */
export function RedisConnsPage(p: Props) {
  const t = useT()
  const tn = useTn()
  const [q, setQ] = useState('')
  const [sort, setSort] = usePref<Sort>('vutty.redisconns.sort', SORT_VALUES, 'name')
  const [view, setView] = usePref('vutty.redisconns.view', VIEWS, 'grid')
  const sorts: SortOption<Sort>[] = [{value: 'name', label: t('Name A–Z')}, {value: 'name-desc', label: t('Name Z–A')}, {value: 'env', label: t('Environment')}]
  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase()
    const list = p.conns.filter(c => !needle || (c.label + '\n' + c.addresses).toLowerCase().includes(needle))
    return [...list].sort((a, b) => (sort === 'name-desc' ? byName(b.label, a.label) : sort === 'env' ? envRank(a.env) - envRank(b.env) || byName(a.label, b.label) : byName(a.label, b.label)))
  }, [p.conns, q, sort])
  const filtering = q.trim() !== ''
  const b = useGroupBrowse({groups: p.groups, items: p.conns, filtering, descending: sort === 'name-desc', dragType: 'application/x-vutty-redisconn', onMove: p.onMove})
  const visible = b.visible(shown)
  return (
    <div className="hosts-page" aria-label={t('Redis')}>
      <div className="page-head">
        <h2>{t('Redis')}</h2>
        <span className="page-acts">
          <button className="ghost-btn" aria-label={t('New group')} onClick={p.onNewGroup}><IconFolderPlus size={14} /> {t('New group')}</button>
          <button className="split-btn" aria-label={t('Add connection')} onClick={p.onNew}><IconPlus size={14} /> {t('Add connection')}</button>
        </span>
      </div>
      <div className="notice">{t('A connection here is reached directly by address, with no SSH server in between — for a managed or cloud Redis. Its password, if any, is stored encrypted in your vault and is never shown again.')}</div>
      {p.conns.length > 0 && <ListToolbar what={t('connections')} query={q} onQuery={setQ} sort={sort} sortOptions={sorts} onSort={setSort} view={view} onView={setView} />}
      <GroupCrumbs b={b} rootLabel={t('All connections')} filtering={filtering} />
      <GroupCards b={b} filtering={filtering} list={view === 'list'} countLabel={n => tn(n, '{n} Redis connection', '{n} Redis connections')} onEdit={p.onEditGroup} onDelete={p.onDeleteGroup} />
      {(p.conns.length > 0 || b.subgroups.length > 0) && <h3 className="sec-title">{t('Connections')}</h3>}
      <div className={'cards' + (view === 'list' ? ' as-list' : '')} role="list" aria-label={t('Redis connections')} data-view={view}>
        {visible.map(c => (
          <div key={c.id} className="card" role="listitem" {...b.drag(c)} onDoubleClick={() => p.onOpen(c)}>
            <span className={'tile ' + envClass(c.env)} title={c.env || t('no environment')}><IconDatabase size={20} /></span>
            <div className="meta">
              <div className="label">{c.label}{c.env === 'prod' && <> <span className="sp-pill bad">PROD</span></>}</div>
              <div className="addr mono">{c.addresses}</div>
              <div className="addr">{b.groupName(c.group_id)}</div>
            </div>
            <div className="actions always">
              <button className="icon ghost" aria-label={t('Open {name}', {name: c.label})} title={t('Open in a tab')} onClick={() => p.onOpen(c)}><IconPlay size={14} /></button>
              <button className="icon ghost" aria-label={t('Edit {name}', {name: c.label})} onClick={() => p.onEdit(c)}><IconEdit size={14} /></button>
              <button className="icon ghost danger" aria-label={t('Delete {name}', {name: c.label})} onClick={() => p.onDelete(c)}><IconTrash size={14} /></button>
            </div>
          </div>
        ))}
      </div>
      {p.conns.length > 0 && filtering && shown.length === 0 && <div className="empty-hint">{t('No connection matches “{query}”.', {query: q.trim()})}</div>}
      {p.conns.length > 0 && !filtering && b.current && visible.length === 0 && <div className="empty-hint">{t('This group has no connections yet.')}</div>}
      {p.conns.length === 0 && <div className="empty-hint">{t('No Redis connections yet. Add the address of a managed or cloud Redis to look at it without any server in between.')}</div>}
    </div>
  )
}

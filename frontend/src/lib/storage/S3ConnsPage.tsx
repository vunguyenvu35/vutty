import {useMemo, useState} from 'react'
import {envClass, envRank} from '../util'
import {useT, useTn} from '../i18n'
import {GroupCards, GroupCrumbs, useGroupBrowse} from '../ui/GroupBrowse'
import {IconBucket, IconEdit, IconFolderPlus, IconPlay, IconPlus, IconTrash} from '../ui/Icons'
import {byName, ListToolbar, usePref, VIEWS, type SortOption} from '../ui/ListTools'
import {providerLabel} from './S3ConnForm'
import type {Group, S3Conn} from '../types'

type Sort = 'name' | 'name-desc' | 'env'
const SORT_VALUES: Sort[] = ['name', 'name-desc', 'env']

interface Props {
  conns: S3Conn[]
  groups: Group[]
  onNew(): void
  onOpen(c: S3Conn): void
  onEdit(c: S3Conn): void
  /** the groups of this page (each page has its own) */
  onNewGroup(): void
  onEditGroup(g: Group): void
  onDeleteGroup(g: Group): void
  /** a card was dropped on a group (groupId '' is out of every group) */
  onMove?(c: S3Conn, groupId: string): void
  onDelete(c: S3Conn): void
}

/**
 * S3 storages (Amazon S3, R2, MinIO…). One card for each; Open browses it in the file screen, next to this computer, where
 * files are copied both ways. The secret key is kept encrypted in the vault and never shown again.
 */
export function S3ConnsPage(p: Props) {
  const t = useT()
  const tn = useTn()
  const [q, setQ] = useState('')
  const [sort, setSort] = usePref<Sort>('vutty.s3conns.sort', SORT_VALUES, 'name')
  const [view, setView] = usePref('vutty.s3conns.view', VIEWS, 'grid')
  const sorts: SortOption<Sort>[] = [{value: 'name', label: t('Name A–Z')}, {value: 'name-desc', label: t('Name Z–A')}, {value: 'env', label: t('Environment')}]
  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase()
    const list = p.conns.filter(c => !needle || [c.label, c.endpoint, c.bucket, providerLabel(c.provider)].join('\n').toLowerCase().includes(needle))
    return [...list].sort((a, b) => (sort === 'name-desc' ? byName(b.label, a.label) : sort === 'env' ? envRank(a.env) - envRank(b.env) || byName(a.label, b.label) : byName(a.label, b.label)))
  }, [p.conns, q, sort])
  const filtering = q.trim() !== ''
  const b = useGroupBrowse({groups: p.groups, items: p.conns, filtering, descending: sort === 'name-desc', dragType: 'application/x-vutty-s3conn', onMove: p.onMove})
  const visible = b.visible(shown)
  return (
    <div className="hosts-page" aria-label={t('S3 Storage')}>
      <div className="page-head">
        <h2>{t('S3 Storage')}</h2>
        <span className="page-acts">
          <button className="ghost-btn" aria-label={t('New group')} onClick={p.onNewGroup}><IconFolderPlus size={14} /> {t('New group')}</button>
          <button className="split-btn" aria-label={t('Add storage')} onClick={p.onNew}><IconPlus size={14} /> {t('Add storage')}</button>
        </span>
      </div>
      <div className="notice">{t('Amazon S3, Cloudflare R2, MinIO, Wasabi or any S3-compatible storage. Open one to browse its buckets next to this computer and copy files both ways, with transfers that continue where they stopped. The secret key is stored encrypted in your vault.')}</div>
      {p.conns.length > 0 && <ListToolbar what={t('storages')} query={q} onQuery={setQ} sort={sort} sortOptions={sorts} onSort={setSort} view={view} onView={setView} />}
      <GroupCrumbs b={b} rootLabel={t('All storages')} filtering={filtering} />
      <GroupCards b={b} filtering={filtering} list={view === 'list'} countLabel={n => tn(n, '{n} S3 storage', '{n} S3 storages')} onEdit={p.onEditGroup} onDelete={p.onDeleteGroup} />
      {(p.conns.length > 0 || b.subgroups.length > 0) && <h3 className="sec-title">{t('Storages')}</h3>}
      <div className={'cards' + (view === 'list' ? ' as-list' : '')} role="list" aria-label={t('S3 storages')} data-view={view}>
        {visible.map(c => (
          <div key={c.id} className="card" role="listitem" {...b.drag(c)} onDoubleClick={() => p.onOpen(c)}>
            <span className={'tile ' + envClass(c.env)} title={c.env || t('no environment')}><IconBucket size={20} /></span>
            <div className="meta">
              <div className="label">
                {c.label}
                {c.env === 'prod' && <> <span className="sp-pill bad">PROD</span></>}
                {c.read_only && <> <span className="sp-pill">{t('read-only')}</span></>}
              </div>
              <div className="addr mono">{providerLabel(c.provider)} · {c.endpoint || 's3.amazonaws.com'}{c.bucket ? ' / ' + c.bucket : ''}</div>
              <div className="addr">{b.groupName(c.group_id)}</div>
            </div>
            <div className="actions always">
              <button className="icon ghost" aria-label={t('Open {name}', {name: c.label})} title={t('Open in the file screen')} onClick={() => p.onOpen(c)}><IconPlay size={14} /></button>
              <button className="icon ghost" aria-label={t('Edit {name}', {name: c.label})} onClick={() => p.onEdit(c)}><IconEdit size={14} /></button>
              <button className="icon ghost danger" aria-label={t('Delete {name}', {name: c.label})} onClick={() => p.onDelete(c)}><IconTrash size={14} /></button>
            </div>
          </div>
        ))}
      </div>
      {p.conns.length > 0 && filtering && shown.length === 0 && <div className="empty-hint">{t('No storage matches “{query}”.', {query: q.trim()})}</div>}
      {p.conns.length > 0 && !filtering && b.current && visible.length === 0 && <div className="empty-hint">{t('This group has no storages yet.')}</div>}
      {p.conns.length === 0 && <div className="empty-hint">{t('No S3 storage yet. Add one with its endpoint and keys to browse its buckets like a folder.')}</div>}
    </div>
  )
}

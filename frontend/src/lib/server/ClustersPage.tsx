import {useMemo, useState} from 'react'
import {envClass, envRank} from '../util'
import {useT, useTn} from '../i18n'
import {GroupCards, GroupCrumbs, useGroupBrowse} from '../ui/GroupBrowse'
import {IconCloud, IconEdit, IconFolderPlus, IconPlay, IconPlus, IconTrash, IconUpload} from '../ui/Icons'
import {byName, ListToolbar, usePref, VIEWS, type SortOption} from '../ui/ListTools'
import type {Cluster, Group} from '../types'

type Sort = 'name' | 'name-desc' | 'env'
const SORT_VALUES: Sort[] = ['name', 'name-desc', 'env']

interface Props {
  clusters: Cluster[]
  groups: Group[]
  onNew(): void
  onOpen(c: Cluster): void
  onEdit(c: Cluster): void
  onReplace(c: Cluster): void
  onDelete(c: Cluster): void
  /** the groups of this page (each page has its own) */
  onNewGroup(): void
  onEditGroup(g: Group): void
  onDeleteGroup(g: Group): void
  /** a cluster card was dropped on a group (groupId '' is out of every group) */
  onMoveCluster?(c: Cluster, groupId: string): void
}

const CLUSTER_DRAG = 'application/x-vutty-cluster'

/**
 * Clusters: Kubernetes clusters reached with a kubeconfig that someone gave you, with no SSH host in between. One card for each; Open
 * shows the cluster in a tab of its own. The kubeconfig is kept encrypted in the vault and is never shown again.
 */
export function ClustersPage(p: Props) {
  const t = useT()
  const tn = useTn()
  const [q, setQ] = useState('')
  const [sort, setSort] = usePref<Sort>('vutty.clusters.sort', SORT_VALUES, 'name')
  const [view, setView] = usePref('vutty.clusters.view', VIEWS, 'grid')
  const sorts: SortOption<Sort>[] = [{value: 'name', label: t('Name A–Z')}, {value: 'name-desc', label: t('Name Z–A')}, {value: 'env', label: t('Environment')}]
  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase()
    const list = p.clusters.filter(c => !needle || (c.label + '\n' + (c.server ?? '') + '\n' + (c.context ?? '')).toLowerCase().includes(needle))
    return [...list].sort((a, b) => (sort === 'name-desc' ? byName(b.label, a.label) : sort === 'env' ? envRank(a.env) - envRank(b.env) || byName(a.label, b.label) : byName(a.label, b.label)))
  }, [p.clusters, q, sort])
  const filtering = q.trim() !== ''
  const b = useGroupBrowse({groups: p.groups, items: p.clusters, filtering, descending: sort === 'name-desc', dragType: CLUSTER_DRAG, onMove: p.onMoveCluster})
  const subgroups = b.subgroups
  const visible = b.visible(shown)
  const current = b.current
  return (
    <div className="hosts-page" aria-label={t('Kubernetes')}>
      <div className="page-head">
        <h2>{t('Kubernetes')}</h2>
        <span className="page-acts">
          <button className="ghost-btn" aria-label={t('New group')} onClick={p.onNewGroup}><IconFolderPlus size={14} /> {t('New group')}</button>
          <button className="split-btn" aria-label={t('Add cluster')} onClick={p.onNew}><IconPlus size={14} /> {t('Add cluster')}</button>
        </span>
      </div>
      <div className="notice">{t('A cluster here is reached with a kubeconfig file, with no SSH server in between. The kubeconfig is stored encrypted in your vault and is never shown again. Add only a kubeconfig from someone you trust: it can sign in with a program of this computer.')}</div>
      {p.clusters.length > 0 && <ListToolbar what={t('clusters')} query={q} onQuery={setQ} sort={sort} sortOptions={sorts} onSort={setSort} view={view} onView={setView} />}
      <GroupCrumbs b={b} rootLabel={t('All clusters')} filtering={filtering} />
      <GroupCards b={b} filtering={filtering} list={view === 'list'} countLabel={n => tn(n, '{n} Cluster', '{n} Clusters')} onEdit={p.onEditGroup} onDelete={p.onDeleteGroup} />
      {(p.clusters.length > 0 || subgroups.length > 0) && <h3 className="sec-title">{t('Clusters')}</h3>}
      <div className={'cards' + (view === 'list' ? ' as-list' : '')} role="list" aria-label={t('Clusters')} data-view={view}>
        {visible.map(c => (
          <div key={c.id} className="card" role="listitem" {...b.drag(c)} onDoubleClick={() => p.onOpen(c)}>
            <span className={'tile ' + envClass(c.env)} title={c.env || t('no environment')}><IconCloud size={20} /></span>
            <div className="meta">
              <div className="label">{c.label}{c.env === 'prod' && <> <span className="sp-pill bad">PROD</span></>}</div>
              <div className="addr mono">{c.server || '–'}</div>
              <div className="addr">{[c.context && t('context {name}', {name: c.context}), b.groupName(c.group_id)].filter(Boolean).join(' · ')}</div>
            </div>
            <div className="actions always">
              <button className="icon ghost" aria-label={t('Open {name}', {name: c.label})} title={t('Open in a tab')} onClick={() => p.onOpen(c)}><IconPlay size={14} /></button>
              <button className="icon ghost" aria-label={t('Edit {name}', {name: c.label})} onClick={() => p.onEdit(c)}><IconEdit size={14} /></button>
              <button className="icon ghost" aria-label={t('Replace the kubeconfig of {name}', {name: c.label})} title={t('Replace the kubeconfig')} onClick={() => p.onReplace(c)}><IconUpload size={14} /></button>
              <button className="icon ghost danger" aria-label={t('Delete {name}', {name: c.label})} onClick={() => p.onDelete(c)}><IconTrash size={14} /></button>
            </div>
          </div>
        ))}
      </div>
      {p.clusters.length > 0 && filtering && shown.length === 0 && <div className="empty-hint">{t('No cluster matches “{query}”.', {query: q.trim()})}</div>}
      {p.clusters.length > 0 && !filtering && visible.length === 0 && <div className="empty-hint">{current ? t('This group has no clusters yet.') : t('No clusters yet. Add the kubeconfig an administrator gave you to look at a cluster without any server in between.')}</div>}
      {p.clusters.length === 0 && <div className="empty-hint">{t('No clusters yet. Add the kubeconfig an administrator gave you to look at a cluster without any server in between.')}</div>}
    </div>
  )
}

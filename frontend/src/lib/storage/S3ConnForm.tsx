import {useState} from 'react'
import {useBackend} from '../backend'
import {useT} from '../i18n'
import {Section, SidePanel} from '../ui/Modal'
import {EnvPicker} from '../ui/EnvPicker'
import {Select} from '../ui/Select'
import {errMsg} from '../util'
import {GroupPicker} from '../server/ClusterForm'
import {DraftNotice, useDraft, useKeepDraft, useRemount} from '../ui/formDraft'
import type {Env, Group, Host, S3Conn, S3ConnInput, S3Provider} from '../types'

/** What each provider is usually reached at: filled in when the provider is picked, so most people only paste their keys. */
export const PROVIDERS: Array<{value: S3Provider; label: string; endpoint: string; region: string; pathStyle: boolean}> = [
  {value: 'aws', label: 'Amazon S3', endpoint: '', region: '', pathStyle: false},
  {value: 'r2', label: 'Cloudflare R2', endpoint: '<account-id>.r2.cloudflarestorage.com', region: 'auto', pathStyle: true},
  {value: 'minio', label: 'MinIO', endpoint: 'minio.example.com:9000', region: 'us-east-1', pathStyle: true},
  {value: 'wasabi', label: 'Wasabi', endpoint: 's3.wasabisys.com', region: 'us-east-1', pathStyle: false},
  {value: 'spaces', label: 'DigitalOcean Spaces', endpoint: 'nyc3.digitaloceanspaces.com', region: 'us-east-1', pathStyle: false},
  {value: 'b2', label: 'Backblaze B2', endpoint: 's3.us-west-004.backblazeb2.com', region: 'us-west-004', pathStyle: false},
  {value: 'custom', label: 'Other S3-compatible', endpoint: 'storage.example.com', region: '', pathStyle: true},
]
export const providerLabel = (p?: string) => PROVIDERS.find(x => x.value === (p || 'aws'))?.label ?? 'S3'

/** The input that saves a storage as it is (the secret key empty: kept), with the changes given. */
export const s3InputOf = (c: S3Conn, change: Partial<S3ConnInput> = {}): S3ConnInput => ({
  label: c.label, group_id: c.group_id ?? '', env: c.env ?? '', provider: c.provider ?? '', endpoint: c.endpoint ?? '', region: c.region ?? '',
  access_key: c.access_key ?? '', secret_key: '', profile: c.profile ?? '', insecure: !!c.insecure, path_style: !!c.path_style, bucket: c.bucket ?? '',
  via_host_id: c.via_host_id ?? '', read_only: !!c.read_only, ...change,
})

type TestState = {status: 'idle' | 'busy'} | {status: 'ok'; buckets: string[]} | {status: 'error'; message: string}

type Props = {conn?: S3Conn; groups: Group[]; hosts: Host[]; onClose(): void; onSaved(c: S3Conn): void; onGroupCreated?(g: Group): void}
type S3Draft = {label: string; env: Env; groupId: string; provider: S3Provider; endpoint: string; region: string; useProfile: boolean; accessKey: string
  profile: string; bucket: string; pathStyle: boolean; insecure: boolean; via: string; readOnly: boolean}

/** Add an S3 storage, or edit one (`conn`): everything can be changed; the secret key is kept unless a new one is typed. */
export function S3ConnForm(props: Props) {
  const [gen, restart] = useRemount()
  return <S3ConnFormInner key={gen} {...props} onDiscardDraft={restart} />
}

function S3ConnFormInner({conn: editing, groups, hosts, onClose, onSaved, onGroupCreated, onDiscardDraft}: Props & {onDiscardDraft(): void}) {
  const be = useBackend()
  const t = useT()
  const draft = useDraft<S3Draft>(editing ? 's3:edit:' + editing.id : 's3:new')
  const d = draft.saved
  // a storage given back from its draft starts from those values (the secret key is never kept)
  const fromDraft: S3Conn | undefined = d && ({id: editing?.id ?? '', label: d.label, env: d.env, group_id: d.groupId, provider: d.provider, endpoint: d.endpoint, region: d.region,
    access_key: d.useProfile ? '' : d.accessKey, profile: d.useProfile ? d.profile : '', bucket: d.bucket, path_style: d.pathStyle, insecure: d.insecure, via_host_id: d.via, read_only: d.readOnly} as S3Conn)
  const start = fromDraft ? {...editing, ...fromDraft} : editing
  const [label, setLabel] = useState(start?.label ?? '')
  const [env, setEnv] = useState<Env>(start?.env ?? '')
  const [groupId, setGroupId] = useState(start?.group_id ?? '')
  const [provider, setProvider] = useState<S3Provider>(start?.provider || 'aws')
  const [endpoint, setEndpoint] = useState(start?.endpoint ?? '')
  const [region, setRegion] = useState(start?.region ?? '')
  const [useProfile, setUseProfile] = useState(d ? d.useProfile : !!start?.profile)
  const [accessKey, setAccessKey] = useState(start?.access_key ?? '')
  const [secretKey, setSecretKey] = useState('')
  const [profile, setProfile] = useState(start?.profile ?? '')
  const [bucket, setBucket] = useState(start?.bucket ?? '')
  const [pathStyle, setPathStyle] = useState(!!start?.path_style)
  const [insecure, setInsecure] = useState(!!start?.insecure)
  const [via, setVia] = useState(start?.via_host_id ?? '')
  const [readOnly, setReadOnly] = useState(!!start?.read_only)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const [test, setTest] = useState<TestState>({status: 'idle'})
  const dirty = useKeepDraft<S3Draft>(draft, {label, env, groupId, provider, endpoint, region, useProfile, accessKey, profile, bucket, pathStyle, insecure, via, readOnly})
  const preset = PROVIDERS.find(p => p.value === provider) ?? PROVIDERS[0]

  const pickProvider = (v: string) => {
    const p = PROVIDERS.find(x => x.value === v) ?? PROVIDERS[0]
    setProvider(p.value)
    setRegion(p.region)
    setPathStyle(p.pathStyle)
    if (p.value === 'aws') setEndpoint('')
  }
  const input = (): S3ConnInput => ({
    label: label.trim(), group_id: groupId, env, provider, endpoint: endpoint.trim(), region: region.trim(),
    access_key: useProfile ? '' : accessKey.trim(), secret_key: useProfile ? '' : secretKey, profile: useProfile ? profile.trim() : '',
    insecure, path_style: pathStyle, bucket: bucket.trim(), via_host_id: via, read_only: readOnly,
  })
  const runTest = async () => {
    setTest({status: 'busy'})
    try { setTest({status: 'ok', buckets: (await be.s3Conns.test(editing?.id ?? '', input())).buckets}) } catch (e) { setTest({status: 'error', message: errMsg(e)}) }
  }
  const save = async () => {
    setErr('')
    if (!label.trim()) return setErr(t('Name is required'))
    if (provider !== 'aws' && !endpoint.trim()) return setErr(t('Enter the endpoint of the service'))
    if (useProfile ? !profile.trim() : !accessKey.trim()) return setErr(useProfile ? t('Enter the name of the profile') : t('Enter the access key'))
    if (!useProfile && !editing && !secretKey) return setErr(t('Enter the secret key'))
    setBusy(true)
    try { const c = editing ? await be.s3Conns.update(editing.id, input()) : await be.s3Conns.add(input()); draft.finish(); onSaved(c) } catch (e) { setErr(errMsg(e)); setBusy(false) }
  }
  const hostOptions = [{value: '', label: t('Directly (no host in between)')}, ...hosts.map(h => ({value: h.id, label: h.label}))]
  return (
    <SidePanel dirty={dirty} title={editing ? t('Edit storage') : t('Add storage')} onClose={onClose}
      footer={<><button onClick={onClose}>{t('Cancel')}</button><button className="primary" disabled={busy} onClick={() => void save()}>{editing ? t('Save') : t('Add')}</button></>}>
      {d && <DraftNotice at={draft.at} secrets onDiscard={() => { draft.finish(); onDiscardDraft() }} />}
      <Section title={t('General')}>
        <input aria-label={t('Storage name')} value={label} onChange={e => setLabel(e.target.value)} placeholder={t('Name')} autoFocus />
        <EnvPicker value={env} onChange={setEnv} />
        <GroupPicker groups={groups} kind="s3" value={groupId} onChange={setGroupId} onCreated={onGroupCreated} saveLabel={editing ? t('Save') : t('Add')} />
      </Section>
      <Section title={t('Service')}>
        <Select label={t('Provider')} value={provider} onChange={pickProvider} options={PROVIDERS.map(p => ({value: p.value, label: p.value === 'custom' ? t('Other S3-compatible') : p.label}))} />
        <label>{t('Endpoint (host or host:port)')}<input value={endpoint} onChange={e => setEndpoint(e.target.value)} placeholder={preset.endpoint || 's3.amazonaws.com'} spellCheck={false} /></label>
        <label>{t('Region')}<input value={region} onChange={e => setRegion(e.target.value)} placeholder={provider === 'aws' ? t('Found from the bucket') : 'us-east-1'} spellCheck={false} /></label>
        <label>{t('Buckets (optional: show only these, separated by commas)')}<input value={bucket} onChange={e => setBucket(e.target.value)} placeholder={t('All the buckets the key can list')} spellCheck={false} /></label>
        <p className="sp-note">{t('Needed when the key may not list all the buckets (no s3:ListAllMyBuckets).')}</p>
        <label className="sp-check"><input type="checkbox" checked={pathStyle} onChange={e => setPathStyle(e.target.checked)} /> {t('Path-style addresses (endpoint/bucket), for MinIO and most self-hosted storages')}</label>
        <label className="sp-check"><input type="checkbox" checked={insecure} onChange={e => setInsecure(e.target.checked)} /> {t('Plain HTTP, not encrypted (only on a private network)')}</label>
      </Section>
      <Section title={t('Keys')}>
        <div className="seg two" role="radiogroup" aria-label={t('Keys')}>
          <button type="button" role="radio" aria-checked={!useProfile} className={'seg-btn' + (!useProfile ? ' on' : '')} onClick={() => setUseProfile(false)}>{t('Access key')}</button>
          <button type="button" role="radio" aria-checked={useProfile} className={'seg-btn' + (useProfile ? ' on' : '')} onClick={() => setUseProfile(true)}>{t('Profile of ~/.aws/credentials')}</button>
        </div>
        {useProfile ? (
          <label>{t('Profile name')}<input value={profile} onChange={e => setProfile(e.target.value)} placeholder="default" spellCheck={false} /></label>
        ) : <>
          <label>{t('Access key ID')}<input value={accessKey} onChange={e => setAccessKey(e.target.value)} autoComplete="off" spellCheck={false} /></label>
          <label>{t('Secret access key')}<input type="password" value={secretKey} onChange={e => setSecretKey(e.target.value)} autoComplete="off" placeholder={editing ? t('Leave empty to keep the current key') : ''} /></label>
        </>}
        <div className="muted">{useProfile ? t('The keys are read from that profile each time the storage is opened; nothing is copied into Vutty.') : t('The secret key is stored encrypted in your vault and is never shown again.')}</div>
      </Section>
      <Section title={t('Access')}>
        <Select label={t('Reach it through')} value={via} onChange={setVia} options={hostOptions} searchable={hosts.length > 8} />
        {via && <div className="muted">{t('Every request goes through the SSH connection of that host: for a storage on a private network.')}</div>}
        <label className="sp-check"><input type="checkbox" checked={readOnly} onChange={e => setReadOnly(e.target.checked)} /> {t('Read-only: browse and download, never change anything')}</label>
        {!via && (
          <div className="row">
            <button type="button" onClick={() => void runTest()} disabled={test.status === 'busy'}>{test.status === 'busy' ? t('Testing…') : t('Test connection')}</button>
            {test.status === 'ok' && <span className="sp-note" role="status">{t('Connected')} · {test.buckets.length ? test.buckets.slice(0, 5).join(', ') + (test.buckets.length > 5 ? ' …' : '') : t('no bucket yet')}</span>}
            {test.status === 'error' && <div className="error" role="alert">{test.message}</div>}
          </div>
        )}
      </Section>
      {err && <div className="error" role="alert">{err}</div>}
    </SidePanel>
  )
}

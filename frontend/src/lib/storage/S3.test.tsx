import {render, screen, waitFor, within} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {S3ConnForm} from './S3ConnForm'
import {S3ConnsPage} from './S3ConnsPage'
import {SftpBrowser} from '../sftp/SftpBrowser'
import {host, makeFake, Providers} from '../../test/fakeBackend'
import type {S3Conn} from '../types'

type Fake = ReturnType<typeof makeFake>
const calls = (be: Fake, n: string) => be.state.calls.filter(c => c[0] === n)
const conn = (c: Partial<S3Conn>): S3Conn => ({id: 'c1', label: 'media', provider: 'r2', endpoint: 'acc.r2.cloudflarestorage.com', region: 'auto', access_key: 'AK', created_at: '', updated_at: '', ...c})

describe('S3ConnForm', () => {
  it('fills the endpoint hint, region and path style from the provider, tests the keys, and sends the secret key only on save', async () => {
    const be = makeFake({})
    const onSaved = vi.fn()
    render(<Providers be={be}><S3ConnForm groups={[]} hosts={[]} onClose={vi.fn()} onSaved={onSaved} /></Providers>)
    await userEvent.type(screen.getByLabelText('Storage name'), 'media')
    await userEvent.click(screen.getByRole('combobox', {name: /Provider/}))
    await userEvent.click(screen.getByRole('option', {name: 'MinIO'}))
    expect(screen.getByLabelText(/Path-style/)).toBeChecked()
    expect(screen.getByLabelText('Endpoint (host or host:port)')).toHaveAttribute('placeholder', 'minio.example.com:9000')
    await userEvent.type(screen.getByLabelText('Endpoint (host or host:port)'), 'minio.lan:9000')
    await userEvent.type(screen.getByLabelText('Access key ID'), 'AK')
    const secret = screen.getByLabelText('Secret access key')
    expect(secret).toHaveAttribute('type', 'password')
    await userEvent.type(secret, 'SK')
    await userEvent.click(screen.getByRole('button', {name: 'Test connection'}))
    expect(await screen.findByRole('status')).toHaveTextContent('Connected · backups, web')
    await userEvent.click(screen.getByRole('button', {name: 'Add'}))
    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    expect(calls(be, 's3Conns.add')[0][1]).toMatchObject({label: 'media', provider: 'minio', endpoint: 'minio.lan:9000', access_key: 'AK', secret_key: 'SK', path_style: true, profile: ''})
  })

  it('a profile of ~/.aws/credentials takes the place of the keys; a storage through a host is tested when opened', async () => {
    const be = makeFake({})
    render(<Providers be={be}><S3ConnForm groups={[]} hosts={[host({id: 'h1', label: 'bastion', hostname: 'b'})]} onClose={vi.fn()} onSaved={vi.fn()} /></Providers>)
    await userEvent.type(screen.getByLabelText('Storage name'), 'aws')
    await userEvent.click(screen.getByRole('radio', {name: 'Profile of ~/.aws/credentials'}))
    expect(screen.queryByLabelText('Secret access key')).toBeNull()
    await userEvent.type(screen.getByLabelText('Profile name'), 'work')
    await userEvent.click(screen.getByRole('combobox', {name: /Reach it through/}))
    await userEvent.click(screen.getByRole('option', {name: 'bastion'}))
    expect(screen.queryByRole('button', {name: 'Test connection'})).toBeNull()
    await userEvent.click(screen.getByRole('button', {name: 'Add'}))
    await waitFor(() => expect(calls(be, 's3Conns.add')[0][1]).toMatchObject({profile: 'work', access_key: '', secret_key: '', via_host_id: 'h1'}))
  })

  it('editing keeps the saved secret key unless a new one is typed', async () => {
    const be = makeFake({})
    be.state.s3Conns = [conn({})]
    render(<Providers be={be}><S3ConnForm conn={be.state.s3Conns[0]} groups={[]} hosts={[]} onClose={vi.fn()} onSaved={vi.fn()} /></Providers>)
    expect(screen.getByLabelText('Secret access key')).toHaveAttribute('placeholder', 'Leave empty to keep the current key')
    await userEvent.click(screen.getByLabelText(/Read-only/))
    await userEvent.click(screen.getByRole('button', {name: 'Save'}))
    await waitFor(() => expect(calls(be, 's3Conns.update')[0].slice(1)).toEqual(['c1', expect.objectContaining({secret_key: '', read_only: true, endpoint: 'acc.r2.cloudflarestorage.com'})]))
  })
})

describe('S3ConnsPage', () => {
  it('shows each storage with its provider, endpoint and bucket, and a read-only badge', async () => {
    const onOpen = vi.fn()
    render(<Providers be={makeFake({})}><S3ConnsPage conns={[conn({bucket: 'site', read_only: true})]} groups={[]} onNew={vi.fn()} onOpen={onOpen} onEdit={vi.fn()} onDelete={vi.fn()} onNewGroup={vi.fn()} onEditGroup={vi.fn()} onDeleteGroup={vi.fn()} /></Providers>)
    const card = screen.getByRole('listitem')
    expect(card).toHaveTextContent('Cloudflare R2 · acc.r2.cloudflarestorage.com / site')
    expect(card).toHaveTextContent('read-only')
    await userEvent.click(within(card).getByRole('button', {name: 'Open media'}))
    expect(onOpen).toHaveBeenCalled()
  })
})

describe('an S3 storage in the file screen', () => {
  const open = async (c: Partial<S3Conn> = {}) => {
    const be = makeFake({})
    be.state.s3Conns = [conn(c)]
    render(<Providers be={be}><SftpBrowser /></Providers>)
    const R = () => screen.getByRole('region', {name: 'Remote'})
    await userEvent.click(within(R()).getByRole('button', {name: 'Select host'}))
    await userEvent.click(await within(R()).findByRole('button', {name: 'Open media (S3)'}))
    await waitFor(() => expect(calls(be, 'sftp.open')[0][1]).toBe('s3:c1'))
    await within(R()).findByRole('row', {name: /readme\.txt/})
    return {be, R}
  }
  const menuOf = () => screen.getByRole('menu')
  const items = () => within(menuOf()).getAllByRole('menuitem').map(i => i.textContent)

  it('has no Edit Permissions, has the S3 items, and makes a share link', async () => {
    const {be, R} = await open()
    await userEvent.pointer({keys: '[MouseRight]', target: within(R()).getByRole('row', {name: /readme\.txt/})})
    expect(items()).not.toContain('Edit Permissions')
    expect(items()).toEqual(expect.arrayContaining(['Copy share link…', 'Properties…', 'Versions…', 'Bucket settings…', 'Delete']))
    for (const b of within(menuOf()).getAllByRole('menuitem')) expect(b.querySelector('.ctx-menu-icon svg')).not.toBeNull()
    await userEvent.click(within(menuOf()).getByRole('menuitem', {name: 'Copy share link…'}))
    const dlg = await screen.findByRole('dialog', {name: /Share link to readme\.txt/})
    await userEvent.click(within(dlg).getByRole('button', {name: 'Make link'}))
    expect(await within(dlg).findByLabelText('Share link')).toHaveValue('https://s3.example.com/readme.txt?X-Amz-Expires=86400&X-Amz-Signature=x')
    await userEvent.click(within(dlg).getByRole('button', {name: 'Copy'}))
    expect(be.state.clipboard).toContain('X-Amz-Signature')
  })

  it('edits the properties of an object, and restores an older version after asking', async () => {
    const {be, R} = await open()
    await userEvent.pointer({keys: '[MouseRight]', target: within(R()).getByRole('row', {name: /readme\.txt/})})
    await userEvent.click(within(menuOf()).getByRole('menuitem', {name: 'Properties…'}))
    const dlg = await screen.findByRole('dialog', {name: /Properties of readme\.txt/})
    const ct = await within(dlg).findByLabelText('Content-Type')
    await userEvent.clear(ct)
    await userEvent.type(ct, 'text/plain')
    await userEvent.click(within(dlg).getByRole('button', {name: 'Save'}))
    await waitFor(() => expect(calls(be, 'sftp.s3SetObjectInfo')[0][3]).toMatchObject({content_type: 'text/plain', metadata: {owner: 'ops'}, tags: {team: 'web'}}))

    await userEvent.pointer({keys: '[MouseRight]', target: within(R()).getByRole('row', {name: /readme\.txt/})})
    await userEvent.click(within(menuOf()).getByRole('menuitem', {name: 'Versions…'}))
    const vd = await screen.findByRole('dialog', {name: /Versions of readme\.txt/})
    await userEvent.click(await within(vd).findByRole('button', {name: 'Restore'}))
    await userEvent.click(await screen.findByRole('button', {name: 'Restore'}))
    await waitFor(() => expect(calls(be, 'sftp.s3RestoreVersion')[0].slice(2)).toEqual(['/readme.txt', 'v1']))
  })

  it('a read-only storage has nothing that changes it', async () => {
    const {R} = await open({read_only: true})
    await userEvent.pointer({keys: '[MouseRight]', target: within(R()).getByRole('row', {name: /readme\.txt/})})
    for (const name of ['Delete', 'Rename', 'New Folder', 'Edit and save back', 'New Bucket']) expect(items()).not.toContain(name)
    await userEvent.click(within(menuOf()).getByRole('menuitem', {name: 'Properties…'}))
    const dlg = await screen.findByRole('dialog', {name: /Properties of readme\.txt/})
    expect(await within(dlg).findByLabelText('Content-Type')).toBeDisabled()
    expect(within(dlg).queryByRole('button', {name: 'Save'})).toBeNull()
  })
})

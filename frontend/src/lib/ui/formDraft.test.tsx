import {render, screen, waitFor} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {clearAllDrafts, DRAFT_TTL_MS, readDraft, writeDraft} from './formDraft'
import {RedisConnAddForm, RedisConnEditForm} from '../server/RedisConnForm'
import type {RedisConn} from '../types'
import {HostForm} from '../hosts/HostForm'
import {SnippetForm} from '../snippets/SnippetForm'
import {host, makeFake, Providers} from '../../test/fakeBackend'

function openRedis(be = makeFake()) {
  const cb = {onClose: vi.fn(), onSaved: vi.fn()}
  const r = render(<Providers be={be}><RedisConnAddForm groups={[]} {...cb} /></Providers>)
  return {be, ...cb, ...r}
}

describe('form drafts: store', () => {
  it('forgets a draft after the time to keep it, and every draft when told to', () => {
    vi.useFakeTimers()
    try {
      writeDraft('x', {a: 1})
      vi.advanceTimersByTime(DRAFT_TTL_MS - 1000)
      expect(readDraft('x')?.value).toEqual({a: 1})
      vi.advanceTimersByTime(2000)
      expect(readDraft('x')).toBeUndefined()
      writeDraft('y', 1)
      clearAllDrafts()
      expect(readDraft('y')).toBeUndefined()
    } finally { vi.useRealTimers() }
  })
})

describe('form drafts: new Redis connection', () => {
  it('gives back what was typed after the panel was closed, without the password', async () => {
    const first = openRedis()
    await userEvent.type(screen.getByLabelText('Connection name'), 'cache')
    await userEvent.type(screen.getByLabelText(/Address\(es\)/), '10.0.0.5:6379')
    await userEvent.type(screen.getByLabelText('Password (optional)'), 's3cret')
    first.unmount() // another page was opened
    expect(JSON.stringify(readDraft('redis:new'))).not.toContain('s3cret')

    openRedis()
    expect(screen.getByLabelText('Connection name')).toHaveValue('cache')
    expect(screen.getByLabelText(/Address\(es\)/)).toHaveValue('10.0.0.5:6379')
    expect(screen.getByLabelText('Password (optional)')).toHaveValue('')
    expect(screen.getByRole('status')).toHaveTextContent(/Restored the unsaved draft from .*Passwords and keys are not kept/)
  })

  it('starts empty again after Discard draft', async () => {
    const first = openRedis()
    await userEvent.type(screen.getByLabelText('Connection name'), 'cache')
    first.unmount()
    openRedis()
    await userEvent.click(screen.getByRole('button', {name: 'Discard draft'}))
    expect(screen.getByLabelText('Connection name')).toHaveValue('')
    expect(screen.queryByText(/Restored the unsaved draft/)).not.toBeInTheDocument()
    expect(readDraft('redis:new')).toBeUndefined()
  })

  it('keeps nothing once the connection is added', async () => {
    const {onSaved} = openRedis()
    await userEvent.type(screen.getByLabelText('Connection name'), 'cache')
    await userEvent.type(screen.getByLabelText(/Address\(es\)/), '10.0.0.5:6379')
    await userEvent.click(screen.getByRole('button', {name: 'Add'}))
    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    expect(readDraft('redis:new')).toBeUndefined()
  })

  it('keeps no draft for a form that was opened and closed untouched', () => {
    openRedis().unmount()
    expect(readDraft('redis:new')).toBeUndefined()
  })
})

describe('form drafts: editing a Redis connection', () => {
  it('gives back the edits after the panel was closed, and keeps nothing once saved', async () => {
    const conn = {id: 'r1', label: 'cache', addresses: '10.0.0.5:6379'} as RedisConn
    const be = makeFake()
    be.state.redisConns = [conn]
    const open = () => { const onSaved = vi.fn(); return {onSaved, ...render(<Providers be={be}><RedisConnEditForm conn={conn} groups={[]} onClose={() => {}} onSaved={onSaved} /></Providers>)} }
    const first = open()
    await userEvent.type(screen.getByLabelText('Connection name'), '-eu')
    first.unmount()
    const {onSaved} = open()
    expect(screen.getByLabelText('Connection name')).toHaveValue('cache-eu')
    await userEvent.click(screen.getByRole('button', {name: 'Save'}))
    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    expect(readDraft('redis:edit:r1')).toBeUndefined()
  })
})

describe('form drafts: hosts and snippets', () => {
  const hostForm = (h?: ReturnType<typeof host>) => render(<Providers be={makeFake()}><HostForm host={h} isNew={!h} groups={[]} hosts={[]} identities={[]} onClose={() => {}} onSaved={() => {}} /></Providers>)

  it('gives back a new host but never its password', async () => {
    const first = hostForm()
    await userEvent.type(screen.getByLabelText('Hostname'), 'db.example.com')
    await userEvent.type(screen.getByLabelText('Password'), 'hunter2')
    first.unmount()
    hostForm()
    expect(screen.getByLabelText('Hostname')).toHaveValue('db.example.com')
    expect(screen.getByLabelText('Password')).toHaveValue('')
  })

  it('does not put the draft of a new host into an edit form', async () => {
    const first = hostForm()
    await userEvent.type(screen.getByLabelText('Hostname'), 'db.example.com')
    first.unmount()
    hostForm(host({id: 'h1', hostname: 'web.example.com'}))
    expect(screen.getByLabelText('Hostname')).toHaveValue('web.example.com')
    expect(screen.queryByText(/Restored the unsaved draft/)).not.toBeInTheDocument()
  })

  it('gives back the unsaved edits of a host to that host only, and Discard draft goes back to what is saved', async () => {
    const h1 = host({id: 'h1', hostname: 'web.example.com'})
    const first = hostForm(h1)
    await userEvent.clear(screen.getByLabelText('Hostname'))
    await userEvent.type(screen.getByLabelText('Hostname'), 'web2.example.com')
    first.unmount()

    const other = hostForm(host({id: 'h2', hostname: 'db.example.com'}))
    expect(screen.getByLabelText('Hostname')).toHaveValue('db.example.com')
    other.unmount()

    hostForm(h1)
    expect(screen.getByLabelText('Hostname')).toHaveValue('web2.example.com')
    await userEvent.click(screen.getByRole('button', {name: 'Discard draft'}))
    expect(screen.getByLabelText('Hostname')).toHaveValue('web.example.com')
    expect(readDraft('host:edit:h1')).toBeUndefined()
  })

  it('keeps no draft for an edit form that was closed unchanged', () => {
    hostForm(host({id: 'h1', hostname: 'web.example.com'})).unmount()
    expect(readDraft('host:edit:h1')).toBeUndefined()
  })

  it('gives back a new snippet', async () => {
    const r = render(<Providers be={makeFake()}><SnippetForm onClose={() => {}} onSaved={() => {}} /></Providers>)
    await userEvent.type(screen.getByLabelText('Snippet label'), 'clean')
    r.unmount()
    render(<Providers be={makeFake()}><SnippetForm onClose={() => {}} onSaved={() => {}} /></Providers>)
    expect(screen.getByLabelText('Snippet label')).toHaveValue('clean')
  })
})

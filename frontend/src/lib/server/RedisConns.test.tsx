import {render, screen, waitFor, within} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {makeFake, Providers} from '../../test/fakeBackend'
import type {Group, RedisConn} from '../types'

vi.mock('../terminal/TerminalPane', () => ({TerminalPane: () => <div data-testid="terminal" />}))

import App from '../../App'

const conn = (o: Partial<RedisConn> = {}): RedisConn => ({id: 'r1', label: 'prod-cache', env: 'prod', addresses: '10.0.0.5:6379', created_at: '2026-11-01T10:00:00Z', updated_at: '2026-11-01T10:00:00Z', ...o})
const calls = (be: ReturnType<typeof makeFake>, n: string) => be.state.calls.filter(c => c[0] === n)
const card = (name: string) => screen.getByText(name, {selector: '.label'}).closest('[role=listitem]') as HTMLElement

async function open(redisConns: RedisConn[] = [conn(), conn({id: 'r2', label: 'dev-cache', env: 'dev', addresses: '127.0.0.1:6379'})], groups: Group[] = []) {
  const be = makeFake({redisConns, groups})
  render(<Providers be={be}><App /></Providers>)
  await userEvent.type(await screen.findByLabelText('Master password'), be.state.password)
  await userEvent.click(screen.getByRole('button', {name: 'Unlock'}))
  await screen.findByRole('list', {name: 'Hosts'})
  await userEvent.click(within(screen.getByRole('navigation', {name: 'Main'})).getByText('Redis'))
  await screen.findByRole('list', {name: 'Redis connections'})
  return be
}

beforeEach(() => { localStorage.clear() })
afterEach(() => vi.restoreAllMocks())

describe('Redis connections page', () => {
  it('lists the connections with their address, and marks only the production one', async () => {
    await open()
    expect(within(card('prod-cache')).getByText('PROD')).toBeInTheDocument()
    expect(within(card('prod-cache')).getByText('10.0.0.5:6379')).toBeInTheDocument()
    expect(within(card('dev-cache')).queryByText('PROD')).toBeNull()
    expect(screen.getByText(/stored encrypted in your vault and is never shown again/)).toBeInTheDocument()
  })

  it('says what to do when there is none yet', async () => {
    await open([])
    expect(screen.getByText(/No Redis connections yet/)).toBeInTheDocument()
  })

  it('asks before it deletes, and does nothing when declined', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const be = await open()
    await userEvent.click(screen.getByRole('button', {name: 'Delete prod-cache'}))
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1))
    expect(confirm.mock.calls[0][0]).toMatch(/Delete the connection "prod-cache"\? Its password, if any, is removed from the vault\./)
    expect(calls(be, 'redisConns.remove')).toHaveLength(0)
    expect(card('prod-cache')).toBeInTheDocument()
    confirm.mockReturnValue(true)
    await userEvent.click(screen.getByRole('button', {name: 'Delete prod-cache'}))
    await waitFor(() => expect(screen.queryByText('prod-cache', {selector: '.label'})).toBeNull())
    expect(calls(be, 'redisConns.remove')).toEqual([['redisConns.remove', 'r1']])
  })
})

describe('Add Redis connection', () => {
  it('saves a new connection with its address, environment and password', async () => {
    const be = await open([])
    await userEvent.click(screen.getByRole('button', {name: 'Add connection'}))
    await userEvent.type(screen.getByLabelText('Connection name'), 'prod-cache')
    await userEvent.type(screen.getByLabelText(/^Address\(es\)/), '10.0.0.5:6379')
    await userEvent.type(screen.getByLabelText(/^Password/), 'secret')
    await userEvent.click(screen.getByRole('button', {name: 'Add'}))
    await waitFor(() => expect(calls(be, 'redisConns.add')).toHaveLength(1))
    expect(calls(be, 'redisConns.add')[0][1]).toMatchObject({label: 'prod-cache', addresses: '10.0.0.5:6379', password: 'secret'})
    expect(await screen.findByText('prod-cache', {selector: '.label'})).toBeInTheDocument()
  })

  it('refuses without a name or an address', async () => {
    await open([])
    await userEvent.click(screen.getByRole('button', {name: 'Add connection'}))
    await userEvent.click(screen.getByRole('button', {name: 'Add'}))
    expect(await screen.findByText('Name is required')).toBeInTheDocument()
    await userEvent.type(screen.getByLabelText('Connection name'), 'prod-cache')
    await userEvent.click(screen.getByRole('button', {name: 'Add'}))
    expect(await screen.findByText('At least one address is required')).toBeInTheDocument()
  })

  it('tests the connection without saving anything', async () => {
    const be = makeFake({redisConns: [], redisConnTestInfo: {mode: 'cluster', version: '7.4.1', role: 'master'}})
    render(<Providers be={be}><App /></Providers>)
    await userEvent.type(await screen.findByLabelText('Master password'), be.state.password)
    await userEvent.click(screen.getByRole('button', {name: 'Unlock'}))
    await screen.findByRole('list', {name: 'Hosts'})
    await userEvent.click(within(screen.getByRole('navigation', {name: 'Main'})).getByText('Redis'))
    await userEvent.click(screen.getByRole('button', {name: 'Add connection'}))
    expect(screen.getByRole('button', {name: 'Test connection'})).toBeDisabled()
    await userEvent.type(screen.getByLabelText(/^Address\(es\)/), 'cache.example.com:6379')
    await userEvent.click(screen.getByRole('button', {name: 'Test connection'}))
    expect(await screen.findByText('Connected · Cluster · 7.4.1')).toBeInTheDocument()
    expect(calls(be, 'redisConns.test')).toEqual([['redisConns.test', expect.objectContaining({addresses: 'cache.example.com:6379'})]])
    expect(calls(be, 'redisConns.add')).toHaveLength(0)
  })

  it('shows the error when the test fails', async () => {
    const be = makeFake({redisConns: [], redisConnTestError: 'could not connect to Redis at cache.example.com:6379: dial tcp: timeout'})
    render(<Providers be={be}><App /></Providers>)
    await userEvent.type(await screen.findByLabelText('Master password'), be.state.password)
    await userEvent.click(screen.getByRole('button', {name: 'Unlock'}))
    await screen.findByRole('list', {name: 'Hosts'})
    await userEvent.click(within(screen.getByRole('navigation', {name: 'Main'})).getByText('Redis'))
    await userEvent.click(screen.getByRole('button', {name: 'Add connection'}))
    await userEvent.type(screen.getByLabelText(/^Address\(es\)/), 'cache.example.com:6379')
    await userEvent.click(screen.getByRole('button', {name: 'Test connection'}))
    expect(await screen.findByText(/dial tcp: timeout/)).toBeInTheDocument()
  })
})

describe('Edit Redis connection', () => {
  it('changes the name and address, and leaves the password alone when left empty', async () => {
    const be = await open()
    await userEvent.click(screen.getByRole('button', {name: 'Edit prod-cache'}))
    const name = screen.getByLabelText('Connection name')
    await userEvent.clear(name)
    await userEvent.type(name, 'prod-cache-2')
    await userEvent.click(screen.getByRole('button', {name: 'Save'}))
    await waitFor(() => expect(calls(be, 'redisConns.update')).toHaveLength(1))
    expect(calls(be, 'redisConns.update')[0]).toEqual(['redisConns.update', 'r1', expect.objectContaining({label: 'prod-cache-2', password: ''})])
    expect(await screen.findByText('prod-cache-2', {selector: '.label'})).toBeInTheDocument()
  })
})

describe('a Redis connection tab', () => {
  async function openProd(be?: ReturnType<typeof makeFake>) {
    const b = be ?? makeFake({redisConns: [conn()]})
    render(<Providers be={b}><App /></Providers>)
    await userEvent.type(await screen.findByLabelText('Master password'), b.state.password)
    await userEvent.click(screen.getByRole('button', {name: 'Unlock'}))
    await screen.findByRole('list', {name: 'Hosts'})
    await userEvent.click(within(screen.getByRole('navigation', {name: 'Main'})).getByText('Redis'))
    await userEvent.click(await screen.findByRole('button', {name: 'Open prod-cache'}))
    return b
  }

  it('opens the session and goes straight to Overview, skipping the connect form', async () => {
    const be = await openProd()
    expect(await screen.findByRole('tab', {name: /^prod-cache$/})).toBeInTheDocument()
    expect(calls(be, 'redisConns.open')).toEqual([['redisConns.open', 'r1']])
    expect(screen.queryByLabelText('Address (host:port)')).toBeNull() // no connect form: it is already connected
    expect(await screen.findByText(be.state.redisConnOpenInfo.version, {exact: false})).toBeInTheDocument()
  })

  it('shows one tab for a connection: opening it again goes to it', async () => {
    const be = await openProd()
    await screen.findByRole('tab', {name: /^prod-cache$/})
    await userEvent.click(screen.getByRole('tab', {name: 'Vaults'}))
    await userEvent.click(await screen.findByRole('button', {name: 'Open prod-cache'}))
    expect(screen.getAllByRole('tab', {name: /^prod-cache$/})).toHaveLength(1)
    expect(calls(be, 'redisConns.open')).toHaveLength(1)
  })

  it('closes the session when the tab closes', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const be = await openProd()
    await screen.findByText(be.state.redisConnOpenInfo.version, {exact: false})
    await userEvent.click(screen.getByRole('button', {name: /Close prod-cache$/}))
    await waitFor(() => expect(calls(be, 'server.close')).toEqual([['server.close', 'redisconn1']]))
  })
})

describe('Groups on the Redis page', () => {
  const groups: Group[] = [{id: 'rg', name: 'Caches', sort_order: 0, kind: 'redis'}, {id: 'hg', name: 'Web servers', sort_order: 1}]
  const conns = [conn({group_id: 'rg'}), conn({id: 'r2', label: 'dev-cache', env: 'dev', addresses: '127.0.0.1:6379'})]

  it('shows only the groups of this page, and opens one to its connections', async () => {
    await open(conns, groups)
    expect(screen.queryByRole('button', {name: 'Open group Web servers'})).toBeNull()
    const caches = screen.getByRole('button', {name: 'Open group Caches'})
    expect(within(caches).getByText('1 Redis connection')).toBeInTheDocument()
    await userEvent.click(caches)
    expect(screen.getByText('prod-cache', {selector: '.label'})).toBeInTheDocument()
    expect(screen.queryByText('dev-cache', {selector: '.label'})).toBeNull()
  })

  it('makes a group of its own, and deletes one without its connections', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const be = await open(conns, groups)
    await userEvent.click(screen.getByRole('button', {name: 'New group'}))
    await userEvent.type(await screen.findByRole('textbox', {name: 'Group name'}), 'Queues')
    await userEvent.click(screen.getByRole('button', {name: 'Save'}))
    await waitFor(() => expect(be.state.groups.find(g => g.name === 'Queues')).toMatchObject({kind: 'redis'}))
    await userEvent.click(screen.getByRole('button', {name: 'Delete group Caches'}))
    await waitFor(() => expect(be.state.groups.some(g => g.id === 'rg')).toBe(false))
    expect(be.state.redisConns.map(c => c.group_id)).toEqual([undefined, undefined])
    expect(calls(be, 'redisConns.delete')).toHaveLength(0)
  })
})

describe('Unsaved changes in the edit panel', () => {
  it('says so once a field changes, and after a group is made in the picker that the connection is not in it until saved', async () => {
    const be = await open([conn()])
    await userEvent.click(within(card('prod-cache')).getByRole('button', {name: 'Edit prod-cache'}))
    const panel = await screen.findByRole('dialog', {name: 'Edit connection'})
    expect(within(panel).queryByText('Unsaved changes')).toBeNull()
    await userEvent.click(within(panel).getByRole('combobox', {name: 'Group, No group'}))
    await userEvent.click(await screen.findByRole('option', {name: 'New group…'}))
    await userEvent.type(within(panel).getByRole('textbox', {name: 'Group name'}), 'Caches{Enter}')
    expect(await within(panel).findByText('Group "Caches" is created. Press Save to put this in it.')).toBeInTheDocument()
    expect(within(panel).getByText('Unsaved changes')).toBeInTheDocument()
    expect(be.state.redisConns[0].group_id).toBeUndefined() // the group exists, the connection is not in it yet
  })
})

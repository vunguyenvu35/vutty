import {render, screen, within} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {Redis} from './Redis'
import {host, makeFake, Providers, type Fake} from '../../test/fakeBackend'

const calls = (be: Fake, n: string) => be.state.calls.filter(c => c[0] === n)
const web = host({id: 'h1', label: 'web-1', hostname: 'w1.example.com', username: 'ubuntu', port: 22})
beforeEach(() => { localStorage.clear(); vi.spyOn(window, 'confirm').mockReturnValue(true) })

function setup() {
  const be = makeFake({hosts: [web]})
  render(<Providers be={be}><Redis sid="srv1" host={web} visible /></Providers>)
  return be
}

describe('the Redis tab', () => {
  it('asks to connect, then shows the Overview and the Keys table, and a key opens its value', async () => {
    const be = setup()
    expect(screen.getByLabelText('Address (host:port)')).toHaveValue('127.0.0.1:6379')
    await userEvent.click(screen.getByRole('button', {name: 'Connect'}))
    expect(calls(be, 'server.redisConnect')[0].slice(1)).toEqual(['127.0.0.1:6379', '', false, 0])
    await screen.findByText(/Standalone/)
    expect(await screen.findByText('12')).toBeInTheDocument() // Overview card: ops per sec
    await userEvent.click(screen.getByRole('button', {name: 'Keys'}))
    await screen.findByRole('button', {name: 'session:abc123'})
    expect(screen.getByRole('button', {name: 'user:42'})).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', {name: 'session:abc123'}))
    await screen.findByText('token-value')
  })

  it('empties the database after a confirm', async () => {
    const be = setup()
    await userEvent.click(screen.getByRole('button', {name: 'Connect'}))
    await screen.findByText(/Standalone/)
    await userEvent.click(screen.getByRole('button', {name: 'Empty database'}))
    expect(window.confirm).toHaveBeenCalledWith('Empty database 0? Every key in it is deleted. This cannot be undone.')
    expect(calls(be, 'server.redisFlush')).toHaveLength(1)
  })

  it('shows a Nodes tab for a cluster, and opening a node switches Keys and Overview to it', async () => {
    const be = setup()
    be.state.server.redis.info = {mode: 'cluster', version: '7.2.4', role: 'master'}
    be.state.server.redis.nodes = [
      {id: 'n1', address: '10.0.0.1:6379', role: 'master', master_id: '', slots: '0-8191', connected: true, self: true},
      {id: 'n2', address: '10.0.0.2:6379', role: 'master', master_id: '', slots: '8192-16383', connected: true, self: false},
    ]
    await userEvent.click(screen.getByRole('button', {name: 'Connect'}))
    await screen.findByText(/Cluster/)
    await userEvent.click(screen.getByRole('button', {name: 'Nodes'}))
    await screen.findByText('10.0.0.1:6379')
    await userEvent.click(screen.getAllByRole('button', {name: 'Open'})[1])
    expect(calls(be, 'server.redisOpenNode')[0].slice(1)).toEqual(['n2'])
    await screen.findByText('Node: 10.0.0.2:6379')
    expect(screen.getByRole('button', {name: 'Overview'})).toHaveAttribute('aria-pressed', 'true')
    await userEvent.click(screen.getByRole('button', {name: 'Back to nodes'}))
    expect(calls(be, 'server.close')[0].slice(1)).toEqual(['node-n2'])
    await screen.findByText('10.0.0.1:6379')
  })

  it('remembers the address typed, for next time', async () => {
    setup()
    await userEvent.clear(screen.getByLabelText('Address (host:port)'))
    await userEvent.type(screen.getByLabelText('Address (host:port)'), '10.0.0.5:6380')
    await userEvent.click(screen.getByRole('button', {name: 'Connect'}))
    await screen.findByText(/Standalone/)
    expect(localStorage.getItem('vutty.redis.address.h1')).toBe('10.0.0.5:6380')
  })

  it('runs a command on the CLI tab and shows its reply', async () => {
    const be = setup()
    be.state.server.redis.cliOutput = 'hello'
    await userEvent.click(screen.getByRole('button', {name: 'Connect'}))
    await screen.findByText(/Standalone/)
    await userEvent.click(screen.getByRole('button', {name: 'CLI'}))
    await userEvent.type(screen.getByLabelText('Redis command'), 'GET greeting')
    await userEvent.click(screen.getByRole('button', {name: 'Run'}))
    expect(calls(be, 'server.redisCommand')[0].slice(1)).toEqual(['GET greeting'])
    expect(await screen.findByText('hello')).toBeInTheDocument()
    expect(screen.getByText('GET greeting')).toBeInTheDocument()
    expect(screen.getByLabelText('Redis command')).toHaveValue('')
  })

  it('recalls past commands with the arrow keys and clears the history', async () => {
    const be = setup()
    await userEvent.click(screen.getByRole('button', {name: 'Connect'}))
    await screen.findByText(/Standalone/)
    await userEvent.click(screen.getByRole('button', {name: 'CLI'}))
    const input = screen.getByLabelText('Redis command')
    await userEvent.type(input, 'PING{enter}')
    await screen.findByText('PING')
    await userEvent.type(input, '{arrowup}')
    expect(input).toHaveValue('PING')
    await userEvent.type(input, '{arrowdown}')
    expect(input).toHaveValue('')
    expect(calls(be, 'server.redisCommand')).toHaveLength(1)
    await userEvent.click(screen.getByRole('button', {name: 'Clear history'}))
    expect(screen.queryByText('PING')).toBeNull()
  })

  it('the database picker moves Keys and Overview together, and names the database before emptying it', async () => {
    const be = setup()
    be.state.server.redis.otherDBs = {5: [{key: 'only:in5', type: 'string', ttl_sec: -1, size_bytes: 8}]}
    await userEvent.click(screen.getByRole('button', {name: 'Connect'}))
    await screen.findByText(/Standalone/)
    const picker = screen.getByRole('combobox', {name: 'Database'})
    await within(picker).findByRole('option', {name: 'db5 · 1 keys'})
    await userEvent.selectOptions(picker, '5')
    expect(calls(be, 'server.redisSelectDB').map(c => c[1])).toEqual([5])
    await userEvent.click(screen.getByRole('button', {name: 'Keys'}))
    await screen.findByRole('button', {name: 'only:in5'})
    expect(screen.queryByRole('button', {name: 'session:abc123'})).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', {name: 'Empty database'}))
    expect(window.confirm).toHaveBeenCalledWith('Empty database 5? Every key in it is deleted. This cannot be undone.')
  })

  it('SELECT in the CLI moves the whole tab, so the picker and Keys follow it', async () => {
    const be = setup()
    be.state.server.redis.otherDBs = {5: [{key: 'only:in5', type: 'string', ttl_sec: -1, size_bytes: 8}]}
    await userEvent.click(screen.getByRole('button', {name: 'Connect'}))
    await screen.findByText(/Standalone/)
    await userEvent.click(screen.getByRole('button', {name: 'CLI'}))
    await userEvent.type(screen.getByRole('textbox'), 'select 5{Enter}')
    await screen.findByText('OK (this tab now uses database 5)')
    expect(screen.getByRole('combobox', {name: 'Database'})).toHaveValue('5')
    await userEvent.click(screen.getByRole('button', {name: 'Keys'}))
    await screen.findByRole('button', {name: 'only:in5'})
  })
})

import {act, render, screen} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {RedisKeys} from './RedisKeys'
import {makeFake, Providers, type Fake} from '../../test/fakeBackend'

const calls = (be: Fake, n: string) => be.state.calls.filter(c => c[0] === n)

function setup() {
  const be = makeFake({})
  be.state.server.redis.values['myset'] = {type: 'set', ttl_sec: -1, set: ['alpha', 'beta'], truncated: false}
  be.state.server.redis.keys.push({key: 'myset', type: 'set', ttl_sec: -1, size_bytes: 10})
  be.state.server.redis.values['myzset'] = {type: 'zset', ttl_sec: -1, zset: [{member: 'a', score: 1}], truncated: false}
  be.state.server.redis.keys.push({key: 'myzset', type: 'zset', ttl_sec: -1, size_bytes: 10})
  render(<Providers be={be}><RedisKeys sid="srv1" /></Providers>)
  return be
}

beforeEach(() => { vi.spyOn(window, 'confirm').mockReturnValue(true) })

describe('the Redis Keys table write path', () => {
  it('deletes a key after confirming, and the row disappears', async () => {
    const be = setup()
    await userEvent.click(await screen.findByRole('button', {name: 'session:abc123'}))
    await userEvent.click(await screen.findByRole('button', {name: 'Delete key'}))
    expect(window.confirm).toHaveBeenCalledWith('Delete the key session:abc123? This cannot be undone.')
    expect(calls(be, 'server.redisDelete')[0][1]).toEqual(['session:abc123'])
    await screen.findByText('4 keys loaded')
    expect(screen.queryByRole('button', {name: 'session:abc123'})).not.toBeInTheDocument()
  })

  it('does not delete when the confirm is declined', async () => {
    vi.mocked(window.confirm).mockReturnValue(false)
    const be = setup()
    await userEvent.click(await screen.findByRole('button', {name: 'session:abc123'}))
    await userEvent.click(await screen.findByRole('button', {name: 'Delete key'}))
    expect(calls(be, 'server.redisDelete')).toHaveLength(0)
    expect(screen.getByRole('button', {name: 'session:abc123'})).toBeInTheDocument()
  })

  it('edits a string value', async () => {
    const be = setup()
    await userEvent.click(await screen.findByRole('button', {name: 'session:abc123'}))
    const box = await screen.findByDisplayValue('token-value')
    await userEvent.clear(box)
    await userEvent.type(box, 'new-value')
    await userEvent.click(screen.getByRole('button', {name: 'Save'}))
    expect(calls(be, 'server.redisSetString')[0].slice(1)).toEqual(['session:abc123', 'new-value'])
  })

  it('saves a string with Cmd+S, and Revert puts the edit back', async () => {
    const be = setup()
    await userEvent.click(await screen.findByRole('button', {name: 'session:abc123'}))
    const box = await screen.findByDisplayValue('token-value')
    expect(screen.getByRole('button', {name: 'Save'})).toBeDisabled()
    expect(screen.queryByRole('button', {name: 'Revert'})).not.toBeInTheDocument()
    await userEvent.type(box, '-x')
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', {name: 'Revert'}))
    expect(box).toHaveValue('token-value')
    expect(calls(be, 'server.redisSetString')).toHaveLength(0)
    await userEvent.type(box, '-y')
    await userEvent.keyboard('{Meta>}s{/Meta}')
    expect(calls(be, 'server.redisSetString')[0].slice(1)).toEqual(['session:abc123', 'token-value-y'])
  })

  it('lets the key tree be made wider or narrower, and remembers it', async () => {
    localStorage.removeItem('vutty.redis.treeWidth')
    setup()
    const handle = await screen.findByRole('separator', {name: 'Resize the key tree'})
    expect(handle).toHaveAttribute('aria-valuenow', '240')
    handle.focus()
    await userEvent.keyboard('{ArrowRight}{Shift>}{ArrowRight}{/Shift}')
    expect(handle).toHaveAttribute('aria-valuenow', '320')
    expect(localStorage.getItem('vutty.redis.treeWidth')).toBe('320')
    await userEvent.keyboard('{Home}')
    expect(handle).toHaveAttribute('aria-valuenow', '240')
  })

  it('lets the value panel be made wider or narrower from its left edge, and remembers it', async () => {
    localStorage.removeItem('vutty.redis.drawerWidth')
    setup()
    await userEvent.click(await screen.findByRole('button', {name: 'user:42'}))
    const handle = await screen.findByRole('separator', {name: 'Resize the value panel'})
    expect(handle).toHaveAttribute('aria-valuenow', '460')
    handle.focus()
    await userEvent.keyboard('{ArrowLeft}{Shift>}{ArrowLeft}{/Shift}') // to the left is wider: the panel opens from the right
    expect(handle).toHaveAttribute('aria-valuenow', '560')
    expect(localStorage.getItem('vutty.redis.drawerWidth')).toBe('560')
    expect(screen.getByRole('dialog')).toHaveStyle({width: '560px'})
    await userEvent.keyboard('{Home}')
    expect(handle).toHaveAttribute('aria-valuenow', '460')
  })

  it('sets and then removes a TTL', async () => {
    const be = setup()
    await userEvent.click(await screen.findByRole('button', {name: 'user:42'}))
    await screen.findByText('Never expires')
    await userEvent.type(screen.getByLabelText('New TTL, in seconds'), '60')
    await userEvent.click(screen.getByRole('button', {name: 'Set TTL'}))
    expect(calls(be, 'server.redisExpire')[0].slice(1)).toEqual(['user:42', 60])
    await screen.findByRole('button', {name: 'Remove expiry'})
    await userEvent.click(screen.getByRole('button', {name: 'Remove expiry'}))
    expect(calls(be, 'server.redisPersist')[0].slice(1)).toEqual(['user:42'])
  })

  it('fills the TTL from a quick choice, and Enter sets it', async () => {
    const be = setup()
    await userEvent.click(await screen.findByRole('button', {name: 'user:42'}))
    await screen.findByText('Never expires')
    await userEvent.click(screen.getByRole('button', {name: '1h'}))
    expect(screen.getByLabelText('New TTL, in seconds')).toHaveValue(3600)
    await userEvent.type(screen.getByLabelText('New TTL, in seconds'), '{Enter}')
    expect(calls(be, 'server.redisExpire')[0].slice(1)).toEqual(['user:42', 3600])
  })

  it('removes and adds a hash field, with confirmation for the removal', async () => {
    const be = setup()
    await userEvent.click(await screen.findByRole('button', {name: 'user:42'}))
    await screen.findByText('Ada')
    await userEvent.click(screen.getAllByRole('button', {name: 'Remove'})[0])
    expect(window.confirm).toHaveBeenCalledWith('Remove the field name?')
    expect(calls(be, 'server.redisHashDel')[0].slice(1)).toEqual(['user:42', 'name'])
    await userEvent.type(screen.getByLabelText('Field'), 'phone')
    await userEvent.type(screen.getByLabelText('Value'), '555-0100')
    await userEvent.click(screen.getByRole('button', {name: 'Add'}))
    expect(calls(be, 'server.redisHashSet')[0].slice(1)).toEqual(['user:42', 'phone', '555-0100'])
  })

  it('removes and adds a set member', async () => {
    const be = setup()
    await userEvent.click(await screen.findByRole('button', {name: 'myset'}))
    await screen.findByText('alpha')
    await userEvent.click(screen.getAllByRole('button', {name: 'Remove'})[0])
    expect(calls(be, 'server.redisSetRem')[0].slice(1)).toEqual(['myset', 'alpha'])
    await userEvent.type(screen.getByLabelText('Member'), 'gamma')
    await userEvent.click(screen.getByRole('button', {name: 'Add'}))
    expect(calls(be, 'server.redisSetAdd')[0].slice(1)).toEqual(['myset', 'gamma'])
  })

  it('removes and adds a sorted set member', async () => {
    const be = setup()
    await userEvent.click(await screen.findByRole('button', {name: 'myzset'}))
    await screen.findByText('a')
    await userEvent.click(screen.getAllByRole('button', {name: 'Remove'})[0])
    expect(calls(be, 'server.redisZRem')[0].slice(1)).toEqual(['myzset', 'a'])
    await userEvent.type(screen.getByLabelText('Member'), 'b')
    await userEvent.type(screen.getByLabelText('Score'), '2')
    await userEvent.click(screen.getByRole('button', {name: 'Add'}))
    expect(calls(be, 'server.redisZAdd')[0].slice(1)).toEqual(['myzset', 'b', 2])
  })
})

class FakeIntersectionObserver {
  static instances: FakeIntersectionObserver[] = []
  constructor(public cb: IntersectionObserverCallback) { FakeIntersectionObserver.instances.push(this) }
  observe() {}
  disconnect() {}
  trigger(isIntersecting: boolean) { this.cb([{isIntersecting} as IntersectionObserverEntry], this as unknown as IntersectionObserver) }
}

describe('the Redis Keys table: loading more by scrolling', () => {
  beforeEach(() => {
    FakeIntersectionObserver.instances = []
    vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver)
  })
  afterEach(() => vi.unstubAllGlobals())

  it('loads the next page on its own once the bottom sentinel is scrolled into view, with no button to click', async () => {
    const be = makeFake({})
    be.state.server.redis.keys = Array.from({length: 250}, (_, i) => ({key: `k:${i}`, type: 'string', ttl_sec: -1, size_bytes: 10}))
    render(<Providers be={be}><RedisKeys sid="srv1" /></Providers>)
    await screen.findByText('200 keys loaded')
    expect(screen.queryByRole('button', {name: /load more/i})).not.toBeInTheDocument()
    act(() => { FakeIntersectionObserver.instances.at(-1)?.trigger(true) })
    await screen.findByText('250 keys loaded')
    expect(screen.getByText('All 250 matching keys are loaded.')).toBeInTheDocument()
  })
})

import {useState} from 'react'
import {render, screen} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {RedisKeyTree} from './RedisKeyTree'
import type {RedisKeyRow} from '../types'

const ROWS: RedisKeyRow[] = [
  {key: 'user:1', type: 'string', ttl_sec: -1, size_bytes: 10},
  {key: 'user:2', type: 'string', ttl_sec: -1, size_bytes: 10},
  {key: 'user:profile:1', type: 'hash', ttl_sec: -1, size_bytes: 10},
  {key: 'session:abc', type: 'string', ttl_sec: 60, size_bytes: 10},
  {key: 'bot_shield', type: 'set', ttl_sec: -1, size_bytes: 10}, // a bare key with no ':' at all
]

// the tree takes its search text from the Keys view's one search box; here a plain input stands in for that box
function WithSearch(p: React.ComponentProps<typeof RedisKeyTree>) {
  const [query, setQuery] = useState('')
  return <><input aria-label="Search the key tree" value={query} onChange={e => setQuery(e.target.value)} /><RedisKeyTree {...p} query={query} /></>
}

function setup(over: Partial<React.ComponentProps<typeof RedisKeyTree>> = {}) {
  const onSelectPrefix = vi.fn()
  const onOpenKey = vi.fn()
  render(<WithSearch rows={ROWS} loading={false} truncated={false} selected="" onSelectPrefix={onSelectPrefix} onOpenKey={onOpenKey} {...over} />)
  return {onSelectPrefix, onOpenKey}
}

describe('the Redis key tree', () => {
  it('groups keys by their : prefix, with a count per folder, and All keys at the top', () => {
    setup()
    expect(screen.getByText('All keys')).toBeInTheDocument()
    expect(screen.getByText('5')).toBeInTheDocument() // All keys' count
    expect(screen.getByRole('button', {name: /user/})).toBeInTheDocument()
    expect(screen.getByText('3')).toBeInTheDocument() // user: has 3 keys under it (1, 2, profile:1)
    // a bare key with no ':' shows at the top level, as a leaf, not a folder
    expect(screen.getByRole('button', {name: /bot_shield/})).toBeInTheDocument()
  })

  it('opens a plain key right away, with no folder to expand', async () => {
    const {onOpenKey} = setup()
    await userEvent.click(screen.getByRole('button', {name: /bot_shield/}))
    expect(onOpenKey).toHaveBeenCalledWith('bot_shield')
  })

  it('clicking a folder selects its prefix and expands it to show its children', async () => {
    const {onSelectPrefix} = setup()
    await userEvent.click(screen.getByRole('button', {name: /^user/}))
    expect(onSelectPrefix).toHaveBeenCalledWith('user')
    expect(await screen.findByRole('button', {name: /^1$/})).toBeInTheDocument()
    expect(screen.getByRole('button', {name: /^2$/})).toBeInTheDocument()
    expect(screen.getByRole('button', {name: /^profile/})).toBeInTheDocument()
  })

  it('opens a leaf key nested inside an expanded folder', async () => {
    const {onOpenKey} = setup()
    await userEvent.click(screen.getByRole('button', {name: /^user/}))
    await userEvent.click(await screen.findByRole('button', {name: /^1$/}))
    expect(onOpenKey).toHaveBeenCalledWith('user:1')
  })

  it('search narrows the tree to matching branches and expands them automatically', async () => {
    setup()
    await userEvent.type(screen.getByLabelText('Search the key tree'), 'session')
    expect(screen.getByRole('button', {name: /session/})).toBeInTheDocument()
    expect(screen.queryByRole('button', {name: /^user/})).not.toBeInTheDocument()
    expect(screen.queryByRole('button', {name: /bot_shield/})).not.toBeInTheDocument()
  })

  it('says when nothing in the tree matches the search', async () => {
    setup()
    await userEvent.type(screen.getByLabelText('Search the key tree'), 'nope-nothing-here')
    expect(screen.getByText('No prefix matches.')).toBeInTheDocument()
  })

  it('finds a key from its whole name, colons and all, without opening every branch under the first match', async () => {
    const key = 'fe:recruiter:seoMetavi:1fa449ea1ef85cc1d5bf9fc3789dfed3'
    const rows: RedisKeyRow[] = [...ROWS, {key, type: 'string', ttl_sec: -1, size_bytes: 10}, {key: 'fe:seeker:x', type: 'string', ttl_sec: -1, size_bytes: 10}]
    const {onOpenKey} = setup({rows})
    await userEvent.type(screen.getByLabelText('Search the key tree'), key)
    expect(screen.queryByText('No prefix matches.')).not.toBeInTheDocument()
    await userEvent.click(screen.getByTitle('Open the value of ' + key))
    expect(onOpenKey).toHaveBeenCalledWith(key)
    expect(screen.queryByTitle('Open the value of fe:seeker:x')).not.toBeInTheDocument()

    await userEvent.clear(screen.getByLabelText('Search the key tree'))
    await userEvent.type(screen.getByLabelText('Search the key tree'), 'seoMetavi:1fa4')
    expect(screen.getByTitle('Open the value of ' + key)).toBeInTheDocument()

    await userEvent.clear(screen.getByLabelText('Search the key tree'))
    await userEvent.type(screen.getByLabelText('Search the key tree'), 'fe')
    expect(screen.getByRole('button', {name: 'fe'})).toBeInTheDocument()
    expect(screen.queryByTitle('Open the value of fe:seeker:x')).not.toBeInTheDocument()
  })

  it('points to the table search when a capped tree has no match', async () => {
    setup({truncated: true})
    await userEvent.type(screen.getByLabelText('Search the key tree'), 'zzz')
    expect(screen.getByText(/the table shows what the search finds in the whole database/)).toBeInTheDocument()
  })

  it('marks the selected prefix', () => {
    setup({selected: 'user'})
    expect(screen.getByRole('button', {name: /^user/}).closest('.sp-tree-row')).toHaveClass('on')
  })
})

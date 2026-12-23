import {fireEvent, render, screen, within} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {RedisKeys, globLiteral} from './RedisKeys'
import {makeFake, Providers, type Fake} from '../../test/fakeBackend'

const calls = (be: Fake, n: string) => be.state.calls.filter(c => c[0] === n)

function setup(onServerInfo?: () => void) {
  const be = makeFake({})
  render(<Providers be={be}><RedisKeys sid="srv1" onServerInfo={onServerInfo} /></Providers>)
  return be
}

async function openMenuItem(name: string) {
  await userEvent.click(await screen.findByRole('button', {name: 'More actions'}))
  await userEvent.click(screen.getByRole('menuitem', {name}))
}

describe('the Redis Keys toolbar', () => {
  it('adds a hash key with its fields and an expiry, then opens it', async () => {
    const be = setup()
    await screen.findByText('3 keys loaded')
    await userEvent.click(screen.getByRole('button', {name: 'Add key'}))
    const dialog = screen.getByRole('dialog', {name: 'Add key'})
    await userEvent.type(within(dialog).getByLabelText('Key name'), 'user:7')
    await userEvent.click(within(dialog).getByRole('radio', {name: 'Hash'}))
    await userEvent.type(within(dialog).getByLabelText('Field 1'), 'name')
    await userEvent.type(within(dialog).getByLabelText('Value 1'), 'Ann')
    await userEvent.click(within(dialog).getByRole('button', {name: 'Add field'}))
    await userEvent.type(within(dialog).getByLabelText('Field 2'), 'age')
    await userEvent.type(within(dialog).getByLabelText('Value 2'), '30')
    await userEvent.type(within(dialog).getByLabelText('Expire after, in seconds'), '60')
    await userEvent.click(within(dialog).getByRole('button', {name: 'Add key'}))

    expect(calls(be, 'server.redisAddKey')[0][1]).toEqual({key: 'user:7', type: 'hash', ttl_sec: 60, hash: {name: 'Ann', age: '30'}})
    expect(screen.queryByRole('dialog', {name: 'Add key'})).not.toBeInTheDocument()
    expect(await screen.findByRole('dialog', {name: 'Value of user:7'})).toBeInTheDocument()
  })

  it('cannot add a key with no name, and shows why an existing key is refused', async () => {
    setup()
    await screen.findByText('3 keys loaded')
    await userEvent.click(screen.getByRole('button', {name: 'Add key'}))
    const dialog = screen.getByRole('dialog', {name: 'Add key'})
    const submit = within(dialog).getByRole('button', {name: 'Add key'})
    expect(submit).toBeDisabled()
    await userEvent.type(within(dialog).getByLabelText('Key name'), 'user:42')
    await userEvent.click(submit)
    expect(await within(dialog).findByText('that key already exists')).toBeInTheDocument()
  })

  it('exports the keys matching the filter as an export file', async () => {
    const be = setup()
    await screen.findByText('3 keys loaded')
    await userEvent.type(screen.getByLabelText('Search keys'), 'user:*')
    await openMenuItem('Export keys…')
    const dialog = screen.getByRole('dialog', {name: 'Export keys'})
    expect(within(dialog).getByRole('radio', {name: /Keys matching the filter/})).toBeChecked()
    await userEvent.click(within(dialog).getByRole('button', {name: 'Export…'}))

    expect(calls(be, 'server.redisExport')[0][1]).toBe('user:*')
    const [, name, text] = calls(be, 'system.saveText')[0]
    expect(name).toMatch(/^redis-keys-.*\.json$/)
    const file = JSON.parse(text as string)
    expect(file.format).toBe('vutty-redis-export')
    expect(file.entries.map((e: {key: string}) => e.key)).toEqual(['user:42'])
    expect(screen.queryByRole('dialog', {name: 'Export keys'})).not.toBeInTheDocument()
  })

  it('shows what a picked file holds, then imports it leaving existing keys alone unless asked', async () => {
    const be = setup()
    be.state.server.redis.importFile = [
      {key: 'user:42', type: 'string', ttl_sec: -1, string: 'new'},
      {key: 'fresh:1', type: 'set', ttl_sec: -1, set: ['a']},
    ]
    await screen.findByText('3 keys loaded')
    await openMenuItem('Import keys…')
    const dialog = await screen.findByRole('dialog', {name: 'Import keys'})
    expect(within(dialog).getByText('picked')).toBeInTheDocument()
    expect(within(dialog).getByText('fresh:1')).toBeInTheDocument()
    expect(within(dialog).getByText('A key already in this database is left as it is; only new keys are written.')).toBeInTheDocument()

    await userEvent.click(within(dialog).getByLabelText('Replace keys that already exist'))
    expect(within(dialog).getByText(/is deleted and written again from the file/)).toBeInTheDocument()
    await userEvent.click(within(dialog).getByLabelText('Replace keys that already exist'))
    await userEvent.click(within(dialog).getByRole('button', {name: 'Import 2 keys'}))

    expect(calls(be, 'server.redisImport')[0].slice(1)).toEqual([2, false])
    expect(screen.queryByRole('dialog', {name: 'Import keys'})).not.toBeInTheDocument()
    expect(await screen.findByText('Imported 1 keys; 1 already there were left alone.')).toBeInTheDocument()
  })

  it('says so when the picked file is not an export', async () => {
    const be = setup()
    be.state.server.redis.importFileError = 'that file is not a Redis export'
    await screen.findByText('3 keys loaded')
    await openMenuItem('Import keys…')
    expect(await screen.findByText('that file is not a Redis export')).toBeInTheDocument()
    expect(screen.queryByRole('dialog', {name: 'Import keys'})).not.toBeInTheDocument()
  })

  it('opens the server info, and refreshes both the table and the tree', async () => {
    const onServerInfo = vi.fn()
    const be = setup(onServerInfo)
    await screen.findByText('3 keys loaded')
    await openMenuItem('Server info')
    expect(onServerInfo).toHaveBeenCalled()

    const before = calls(be, 'server.redisKeys').length
    be.state.server.redis.keys.push({key: 'late:1', type: 'string', ttl_sec: -1, size_bytes: 1})
    await userEvent.click(screen.getByRole('button', {name: 'Refresh'}))
    await screen.findByText('4 keys loaded')
    expect(screen.getByRole('button', {name: 'late'})).toBeInTheDocument()
    expect(calls(be, 'server.redisKeys').length).toBeGreaterThanOrEqual(before + 2)
  })
})

describe('the right-click menu on keys and folders', () => {
  beforeEach(() => { vi.spyOn(window, 'confirm').mockReturnValue(true) })
  const items = () => screen.getAllByRole('menuitem').map(i => i.textContent)

  it('offers a key its actions in the table, copies its name and deletes it after asking', async () => {
    const be = setup()
    const row = (await screen.findByRole('button', {name: 'session:abc123'})).closest('tr')!
    fireEvent.contextMenu(row)
    expect(items()).toEqual(['Open value', 'Copy key name', 'Export this key…', 'Delete key…'])
    await userEvent.click(screen.getByRole('menuitem', {name: 'Copy key name'}))
    expect(calls(be, 'system.writeClipboard')[0][1]).toBe('session:abc123')
    fireEvent.contextMenu(screen.getByRole('button', {name: 'session:abc123'}).closest('tr')!)
    await userEvent.click(screen.getByRole('menuitem', {name: 'Delete key…'}))
    expect(window.confirm).toHaveBeenCalled()
    expect(calls(be, 'server.redisDelete')[0][1]).toEqual(['session:abc123'])
  })

  it('offers a folder in the tree its own actions: add a key under it, and export it', async () => {
    setup()
    const folder = (await screen.findByRole('button', {name: 'user'})).closest('.sp-tree-row')!
    fireEvent.contextMenu(folder)
    expect(items()).toEqual(['Expand', 'Show the keys in user', 'Add a key here…', 'Copy prefix', 'Export this folder…'])
    await userEvent.click(screen.getByRole('menuitem', {name: 'Add a key here…'}))
    expect(within(screen.getByRole('dialog', {name: 'Add key'})).getByLabelText('Key name')).toHaveValue('user:')
    await userEvent.click(within(screen.getByRole('dialog', {name: 'Add key'})).getByRole('button', {name: 'Cancel'}))
    fireEvent.contextMenu(screen.getByRole('button', {name: 'user'}).closest('.sp-tree-row')!)
    await userEvent.click(screen.getByRole('menuitem', {name: 'Export this folder…'}))
    expect(within(screen.getByRole('dialog', {name: 'Export keys'})).getByText('user:*')).toBeInTheDocument()
  })
})

describe('globLiteral', () => {
  it('escapes the glob characters, so a key or prefix matches only itself', () => {
    expect(globLiteral('plain:key')).toBe('plain:key')
    expect(globLiteral('a*b?c[1]\\d')).toBe('a\\*b\\?c\\[1\\]\\\\d')
  })
})

describe('searching keys', () => {
  const want = 'fe:recruiter:seoMetavi:e7afc74cfa04f283a540604ea21c3461'
  function big(scanPage = 50) {
    const be = makeFake({})
    for (let i = 0; i < 400; i++) be.state.server.redis.keys.push({key: `noise:${i}`, type: 'string', ttl_sec: -1, size_bytes: 1})
    be.state.server.redis.keys.push({key: want, type: 'string', ttl_sec: -1, size_bytes: 1})
    be.state.server.redis.scanPage = scanPage
    render(<Providers be={be}><RedisKeys sid="srv1" /></Providers>)
    return be
  }

  it('keeps scanning past pages with no match, and finds a key from part of its name', async () => {
    const be = big()
    await screen.findByText(/keys loaded/)
    await userEvent.type(screen.getByLabelText('Search keys'), 'e7afc74c')
    expect(await screen.findByRole('button', {name: want}, {timeout: 3000})).toBeInTheDocument()
    expect(screen.getByText('The only key holding “e7afc74c” is loaded.')).toBeInTheDocument()
    expect(calls(be, 'server.redisKeys').filter(c => c[1] === 'e7afc74c').length).toBeGreaterThan(2)
    expect(screen.queryByText(/No key matches/)).not.toBeInTheDocument()
  })

  it('says there is no match only once the whole keyspace is scanned', async () => {
    big()
    await screen.findByText(/keys loaded/)
    await userEvent.type(screen.getByLabelText('Search keys'), 'nothing-like-it')
    expect(await screen.findByText('No key matches “nothing-like-it”.', {}, {timeout: 3000})).toBeInTheDocument()
  })

  it('can be stopped, and picked up again', async () => {
    const be = big(1)
    let release!: () => void
    const gate = new Promise<void>(r => { release = r })
    const real = be.server.redisKeys
    be.server.redisKeys = async (...a) => { if (a[2]) await gate; return real(...a) }
    await screen.findByText(/keys loaded/)
    await userEvent.type(screen.getByLabelText('Search keys'), 'e7afc74c')
    await userEvent.click(await screen.findByRole('button', {name: 'Stop'}))
    release()
    expect(await screen.findByText('Search stopped: there are keys it has not looked at yet.')).toBeInTheDocument()
    be.server.redisKeys = real
    await userEvent.click(screen.getByRole('button', {name: 'Keep searching'}))
    expect(await screen.findByRole('button', {name: want}, {timeout: 5000})).toBeInTheDocument()
  })

  it('exports what the search shows: plain text becomes a contains-pattern', async () => {
    big()
    await screen.findByText(/keys loaded/)
    await userEvent.type(screen.getByLabelText('Search keys'), 'e7afc74c')
    await screen.findByRole('button', {name: want}, {timeout: 3000})
    await openMenuItem('Export keys…')
    expect(within(screen.getByRole('dialog', {name: 'Export keys'})).getByText('*e7afc74c*')).toBeInTheDocument()
  })
})

describe('one search box for the tree and the table', () => {
  it('narrows the tree too, but a folder picked in the tree leaves the tree whole', async () => {
    setup()
    await screen.findByText('3 keys loaded')
    const tree = screen.getByRole('navigation', {name: 'Key prefixes'})
    expect(screen.queryByLabelText('Search the key tree')).not.toBeInTheDocument()
    await userEvent.type(screen.getByLabelText('Search keys'), 'session')
    expect(within(tree).getByRole('button', {name: 'session'})).toBeInTheDocument()
    expect(within(tree).queryByRole('button', {name: 'user'})).not.toBeInTheDocument()
    await userEvent.clear(screen.getByLabelText('Search keys'))
    await userEvent.click(within(tree).getByRole('button', {name: 'user'}))
    expect(screen.getByLabelText('Search keys')).toHaveValue('user:*')
    expect(within(tree).getByRole('button', {name: 'session'})).toBeInTheDocument()
  })
})

import {render, screen, within} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {RedisOverview} from './RedisOverview'
import {makeFake, Providers} from '../../test/fakeBackend'

function setup() {
  const be = makeFake({})
  render(<Providers be={be}><RedisOverview sid="srv1" visible /></Providers>)
  return be
}

describe('the Redis Overview', () => {
  beforeEach(() => localStorage.clear())

  it('shows the numbers at a glance, with memory against its limit', async () => {
    setup()
    expect(await screen.findByRole('heading', {name: 'Redis 7.2.4'})).toBeInTheDocument()
    expect(screen.getByText('2.00M')).toBeInTheDocument()
    expect(screen.getByText('of 8.00M (25%)')).toBeInTheDocument()
    expect(screen.getByText('97.1 %')).toBeInTheDocument() // 4000 hits, 120 misses
  })

  it('folds every INFO section, opens one on a click, and remembers it', async () => {
    setup()
    const head = await screen.findByRole('button', {name: /Memory\s*3/})
    expect(head).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByText('maxmemory_policy')).not.toBeInTheDocument()
    await userEvent.click(head)
    expect(head).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByText('allkeys-lru')).toBeInTheDocument()
    expect(JSON.parse(localStorage.getItem('vutty.redis.infoOpen') || '[]')).toEqual(['Memory'])
    expect(screen.getByRole('button', {name: /Modules\s*0/})).toBeInTheDocument()
  })

  it('filters fields across every section by name or value, opening what matches', async () => {
    setup()
    await screen.findByRole('heading', {name: 'Redis 7.2.4'})
    await userEvent.type(screen.getByLabelText('Filter the fields'), 'lru')
    expect(screen.getByText('1 matching field')).toBeInTheDocument()
    const sections = screen.getAllByRole('button', {expanded: true})
    expect(sections).toHaveLength(1)
    expect(within(sections[0]).getByText('Memory')).toBeInTheDocument()
    expect(screen.getByText('maxmemory_policy')).toBeInTheDocument()
    await userEvent.clear(screen.getByLabelText('Filter the fields'))
    await userEvent.type(screen.getByLabelText('Filter the fields'), 'nothing-like-this')
    expect(screen.getByText('No field matches “nothing-like-this”.')).toBeInTheDocument()
  })

  it('turns Auto refresh off and remembers that', async () => {
    setup()
    const sw = await screen.findByRole('switch', {name: 'Auto refresh'})
    expect(sw).toHaveAttribute('aria-checked', 'true')
    await userEvent.click(sw)
    expect(sw).toHaveAttribute('aria-checked', 'false')
    expect(localStorage.getItem('vutty.redis.autoRefresh')).toBe('0')
  })
})

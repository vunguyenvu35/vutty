import {render, screen, waitFor, within} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {EnvironmentsSettings} from './EnvironmentsSettings'
import {host, makeFake, Providers} from '../../test/fakeBackend'

function setup() {
  const be = makeFake({hosts: [host({id: 'a', env: 'uat'}), host({id: 'b', env: 'uat'}), host({id: 'c', env: 'qa'}), host({id: 'd', env: 'prod'})]})
  render(<Providers be={be}><EnvironmentsSettings /></Providers>)
  return be
}

const row = (name: string) => screen.getByText(name, {selector: 'i'}).closest('.setting-row') as HTMLElement

describe('EnvironmentsSettings', () => {
  it('lists the custom environments with what is in them, not the built-in ones', async () => {
    setup()
    expect(await screen.findByText('uat', {selector: 'i'})).toBeInTheDocument()
    expect(within(row('uat')).getByText('2 hosts')).toBeInTheDocument()
    expect(within(row('qa')).getByText('1 host')).toBeInTheDocument()
    expect(screen.queryByText('prod', {selector: 'i'})).toBeNull()
  })

  it('renames an environment on every record in it', async () => {
    const be = setup()
    await userEvent.click(await screen.findByRole('button', {name: 'Rename uat'}))
    const input = screen.getByLabelText('New name for uat')
    await userEvent.clear(input)
    await userEvent.type(input, 'Pre-Prod{Enter}')
    await waitFor(() => expect(be.state.hosts.filter(h => h.env === 'pre-prod').map(h => h.id)).toEqual(['a', 'b']))
    expect(await screen.findByText('pre-prod', {selector: 'i'})).toBeInTheDocument()
  })

  it('removes an environment after confirming, leaving the hosts without one', async () => {
    const be = setup()
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    await userEvent.click(await screen.findByRole('button', {name: 'Remove qa'}))
    await waitFor(() => expect(be.state.hosts.find(h => h.id === 'c')!.env).toBeUndefined())
    expect(be.state.hosts).toHaveLength(4) // nothing deleted
    await waitFor(() => expect(screen.queryByText('qa', {selector: 'i'})).toBeNull())
  })

  it('does nothing when the removal is not confirmed', async () => {
    const be = setup()
    vi.spyOn(window, 'confirm').mockReturnValue(false)
    await userEvent.click(await screen.findByRole('button', {name: 'Remove qa'}))
    expect(be.state.calls.some(c => c[0] === 'hosts.renameEnv')).toBe(false)
  })
})

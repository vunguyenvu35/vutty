import {createEvent, act, cleanup, fireEvent, render, screen, waitFor, within} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {host, makeFake, Providers} from './test/fakeBackend'
import {DEFAULT_SETTINGS} from './lib/settings/defaults'

const typed = vi.hoisted(() => ({text: [] as string[], ready: true}))
vi.mock('./lib/terminal/TerminalPane', async () => {
  const {useEffect} = await import('react')
  const {registerPane} = await import('./lib/terminal/panes')
  return {
    TerminalPane: (p: {hostId: string; paneId?: string; initialInput?: string; onExit(): void}) => {
      useEffect(() => (p.paneId ? registerPane(p.paneId, t => { if (!typed.ready) return false; typed.text.push(t); return true }) : undefined), [p.paneId])
      return <div data-testid="terminal" data-host={p.hostId} data-initial={p.initialInput}><button onClick={p.onExit}>exit-{p.hostId}</button></div>
    },
  }
})

import App from './App'
import {SHOW_CRYPTO_DONATE} from './lib/donate'

function setup(extra: Parameters<typeof makeFake>[0] = {}) {
  const be = makeFake({hosts: [host({id: 'h1', label: 'web-1'}), host({id: 'h2', label: 'db-1'})], ...extra})
  render(<Providers be={be}><App /></Providers>)
  return be
}

async function unlock(be: ReturnType<typeof makeFake>) {
  await userEvent.type(await screen.findByLabelText('Master password'), be.state.password)
  await userEvent.click(screen.getByRole('button', {name: 'Unlock'}))
  await screen.findByRole('list', {name: 'Hosts'})
}

const hostCard = (name: string) => screen.getByText(name, {selector: '.label'})

// the VNC viewer draws on a canvas, which jsdom does not have: the App tests only see that its tab opens
vi.mock('@novnc/novnc', () => ({default: class extends EventTarget { scaleViewport = false; resizeSession = false; background = ''; viewOnly = false; disconnect() {} focus() {} }}))

describe('App', () => {
  it('starts on the unlock screen and shows hosts after unlocking', async () => {
    const be = setup()
    expect(await screen.findByRole('form', {name: 'Unlock vault'})).toBeInTheDocument()
    expect(screen.queryByText('web-1')).toBeNull()
    await unlock(be)
    expect(hostCard('web-1')).toBeInTheDocument()
    expect(screen.getByPlaceholderText(/Find a host or ssh user@hostname/)).toBeInTheDocument()
    expect(screen.getByRole('tab', {name: 'Vaults', selected: true})).toBeInTheDocument()
  })

  it('shows the create-vault flow on first run', async () => {
    setup({vault: {exists: false, unlocked: false, keychain_enabled: false, auto_lock_minutes: 15}})
    expect(await screen.findByRole('form', {name: 'Create vault'})).toBeInTheDocument()
  })

  it('opens a tab per double-click, switches and closes tabs', async () => {
    const be = setup()
    await unlock(be)
    await userEvent.dblClick(hostCard('web-1'))
    await userEvent.dblClick(hostCard('db-1'))
    expect(screen.getAllByTestId('terminal')).toHaveLength(2)
    expect(screen.getAllByRole('tab', {selected: true})).toHaveLength(1)
    expect(screen.getAllByRole('tab', {selected: true})[0]).toHaveTextContent('db-1') // newest tab is active
    await userEvent.click(screen.getByRole('tab', {name: 'Vaults'}))
    expect(screen.getByRole('tab', {name: 'Vaults'})).toHaveAttribute('aria-selected', 'true')
    expect(screen.getAllByTestId('terminal')).toHaveLength(2) // sessions keep running behind the home tab
    await userEvent.click(screen.getByLabelText('Close web-1'))
    expect(screen.getAllByTestId('terminal')).toHaveLength(1)
    await userEvent.click(screen.getByLabelText('Close db-1'))
    expect(screen.queryAllByTestId('terminal')).toHaveLength(0)
    expect(screen.getByRole('tab', {name: 'Vaults', selected: true})).toBeInTheDocument()
  })

  it('splits the active pane right and down', async () => {
    const be = setup()
    await unlock(be)
    expect(screen.getByLabelText('Split right')).toBeDisabled() // only meaningful inside a terminal tab
    await userEvent.dblClick(hostCard('web-1'))
    await userEvent.click(screen.getByLabelText('Split right'))
    expect(screen.getAllByTestId('terminal')).toHaveLength(2)
    await userEvent.click(screen.getByLabelText('Split down'))
    expect(screen.getAllByTestId('terminal')).toHaveLength(3)
    expect(screen.getAllByTestId('terminal').every(t => t.getAttribute('data-host') === 'h1')).toBe(true)
  })

  it('removes a pane when its shell exits and the tab when the last pane exits', async () => {
    const be = setup()
    await unlock(be)
    await userEvent.dblClick(hostCard('web-1'))
    await userEvent.click(screen.getByLabelText('Split right'))
    await userEvent.click(screen.getAllByText('exit-h1')[0])
    expect(screen.getAllByTestId('terminal')).toHaveLength(1)
    await userEvent.click(screen.getByText('exit-h1'))
    expect(screen.queryAllByTestId('terminal')).toHaveLength(0)
    expect(screen.getByRole('tab', {name: 'Vaults', selected: true})).toBeInTheDocument()
  })

  it('returns to the unlock screen when the vault auto-locks', async () => {
    const be = setup()
    await unlock(be)
    be.state.vault = {...be.state.vault, unlocked: false}
    act(() => be.emit('vault:locked'))
    expect(await screen.findByRole('form', {name: 'Unlock vault'})).toBeInTheDocument()
  })

  it('the Lock button locks the vault', async () => {
    const be = setup()
    await unlock(be)
    await userEvent.click(screen.getByRole('button', {name: /Lock vault/}))
    expect(await screen.findByRole('form', {name: 'Unlock vault'})).toBeInTheDocument()
  })

  it('creates a host through the form', async () => {
    const be = setup({hosts: []})
    await unlock(be)
    await userEvent.click(screen.getByLabelText('New host'))
    await userEvent.type(screen.getByLabelText('Hostname'), 'new.example.com')
    await userEvent.click(screen.getByRole('button', {name: 'Save'}))
    expect(await screen.findByText('new.example.com', {selector: '.label'})).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('deletes a host after confirmation', async () => {
    const be = setup()
    await unlock(be)
    await userEvent.click(screen.getByLabelText('More actions for web-1'))
    await userEvent.click(screen.getByRole('menuitem', {name: 'Delete'}))
    await waitFor(() => expect(screen.queryByText('web-1', {selector: '.label'})).toBeNull())
    expect(be.state.hosts.map(h => h.id)).toEqual(['h2'])
  })

  it('does not delete when the confirmation is declined', async () => {
    const be = setup()
    await unlock(be)
    vi.spyOn(window, 'confirm').mockReturnValue(false)
    await userEvent.click(screen.getByLabelText('More actions for web-1'))
    await userEvent.click(screen.getByRole('menuitem', {name: 'Delete'}))
    expect(be.state.hosts).toHaveLength(2)
  })

  it('opens each panel from the sidebar and closes with Escape', async () => {
    const be = setup()
    await unlock(be)
    await userEvent.click(screen.getByRole('button', {name: /Import \/ Export/}))
    expect(await screen.findByRole('dialog', {name: 'Import & export'})).toBeInTheDocument()
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('applies the theme from settings', async () => {
    const be = setup({settings: {...DEFAULT_SETTINGS, theme: 'light'}})
    await unlock(be)
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe('light'))
  })
})

describe('App navigation and quick connect', () => {
  it('switches between Hosts, Keychain and Port Forwarding pages', async () => {
    const be = setup({forwards: [{id: 'f1', host_id: 'h1', type: 'dynamic', bind_addr: '127.0.0.1', bind_port: 1080, auto_start: false}]})
    await unlock(be)
    await userEvent.click(screen.getByRole('button', {name: 'Keychain'}))
    expect(screen.getByRole('heading', {name: 'Keys'})).toBeInTheDocument()
    expect(screen.getByRole('button', {name: 'Keychain'})).toHaveAttribute('aria-current', 'page')
    await userEvent.click(screen.getByRole('button', {name: 'Port Forwarding'}))
    expect(await screen.findByText(/SOCKS5 127\.0\.0\.1:1080/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', {name: 'Hosts'}))
    expect(hostCard('web-1')).toBeInTheDocument()
  })

  it('a forward card has Edit, which opens the docked panel on the Port Forwarding page', async () => {
    const be = setup({forwards: [{id: 'f1', host_id: 'h1', type: 'dynamic', bind_addr: '127.0.0.1', bind_port: 1080, auto_start: false}]})
    await unlock(be)
    await userEvent.click(screen.getByRole('button', {name: 'Port Forwarding'}))
    await userEvent.click(await screen.findByRole('button', {name: 'Edit Dynamic Rule'}))
    expect(await screen.findByRole('dialog', {name: 'Edit Port Forwarding'})).toBeInTheDocument()
  })

  it('the Forwards button of a host card opens New Port Forwarding with that host already chosen', async () => {
    const be = setup()
    await unlock(be)
    await userEvent.click(screen.getByLabelText('More actions for db-1'))
    await userEvent.click(screen.getByRole('menuitem', {name: 'Forwards'}))
    expect(await screen.findByRole('heading', {name: 'Port Forwarding'})).toBeInTheDocument()
    await userEvent.click(await screen.findByRole('button', {name: 'Skip wizard'}))
    expect(screen.getByRole('combobox', {name: /^Host, db-1/})).toBeInTheDocument()
  })

  it('quick connect to an unknown host opens the New host panel prefilled', async () => {
    const be = setup()
    await unlock(be)
    await userEvent.type(screen.getByLabelText('Search hosts'), 'ssh deploy@new.example.org:2200{Enter}')
    expect(await screen.findByRole('dialog', {name: 'New host'})).toBeInTheDocument()
    expect(screen.getByLabelText('Hostname')).toHaveValue('new.example.org')
    expect(screen.getByLabelText('Port')).toHaveValue('2200')
    expect(screen.getByLabelText('Username')).toHaveValue('deploy')
    await userEvent.click(screen.getByRole('button', {name: 'Save'}))
    await waitFor(() => expect(be.state.hosts.some(h => h.hostname === 'new.example.org' && h.port === 2200)).toBe(true))
    // the draft must be created as a new record, not overwrite an existing one
    expect(be.state.hosts).toHaveLength(3)
  })

  it('the + opens a New Tab with a search box and the recent connections; picking a host turns it into that connection', async () => {
    localStorage.removeItem('vutty.recent')
    const be = setup()
    await unlock(be)
    await userEvent.dblClick(hostCard('web-1'))
    await userEvent.click(screen.getByLabelText('New connection'))
    expect(screen.getByRole('tab', {name: 'New Tab', selected: true})).toBeInTheDocument()
    expect(screen.getByLabelText('Search hosts or tabs')).toHaveFocus()
    const recent = screen.getByRole('listbox', {name: 'Recent connections'})
    expect(within(recent).getAllByRole('option').map(o => o.textContent)).toEqual(expect.arrayContaining([expect.stringContaining('web-1')]))
    expect(within(recent).getAllByRole('option')[0]).toHaveTextContent('web-1') // the one used just now comes first
    expect(within(recent).queryByText('Local Terminal')).toBeNull() // Local Terminal is not a recent connection
    await userEvent.type(screen.getByLabelText('Search hosts or tabs'), 'db')
    await userEvent.keyboard('{Enter}')
    expect(await screen.findAllByTestId('terminal')).toHaveLength(2)
    expect(screen.getByRole('tab', {name: /db-1/, selected: true})).toBeInTheDocument()
    expect(screen.queryByRole('tab', {name: 'New Tab'})).toBeNull() // the blank tab became the connection
  })

  it('the New Tab also finds open tabs and switches to them', async () => {
    const be = setup()
    await unlock(be)
    await userEvent.dblClick(hostCard('web-1'))
    await userEvent.click(screen.getByLabelText('New connection'))
    await userEvent.click(screen.getByLabelText('New connection'))
    expect(screen.getByRole('tab', {name: 'New Tab (2)', selected: true})).toBeInTheDocument()
    await userEvent.type(screen.getAllByLabelText('Search hosts or tabs').at(-1)!, 'web')
    await userEvent.click(within(screen.getByRole('listbox', {name: 'Results'})).getByRole('option', {name: /Open tab/}))
    expect(screen.getByRole('tab', {name: /web-1/, selected: true})).toBeInTheDocument()
  })

  it('a host that also has Telnet first asks which protocol to use', async () => {
    const be = setup({hosts: [host({id: 'h1', label: 'switch', hostname: '10.0.0.2', telnet_enabled: true, telnet_port: 23} as never)]})
    await unlock(be)
    await userEvent.dblClick(hostCard('switch'))
    expect(screen.getByRole('radiogroup', {name: 'Protocol'})).toBeInTheDocument()
    expect(screen.queryByTestId('terminal')).toBeNull()
    await userEvent.click(screen.getByRole('radio', {name: /Telnet/}))
    expect(screen.getByRole('note')).toHaveTextContent(/not encrypted/)
    await userEvent.click(screen.getByRole('button', {name: 'Continue'}))
    expect(await screen.findByTestId('terminal')).toHaveAttribute('data-host', 'telnet:h1')
    expect(screen.getByRole('tab', {name: /switch \(Telnet\)/, selected: true})).toBeInTheDocument()
  })

  it('Panel on the protocol screen turns the tab into a server panel, with no terminal', async () => {
    const be = setup({hosts: [host({id: 'h1', label: 'switch', hostname: '10.0.0.2', telnet_enabled: true, telnet_port: 23} as never)]})
    await unlock(be)
    await userEvent.dblClick(hostCard('switch'))
    expect(screen.getByRole('radio', {name: /Panel/})).toBeInTheDocument()
    await userEvent.click(screen.getByRole('radio', {name: /Panel/}))
    await userEvent.click(screen.getByRole('button', {name: 'Continue'}))
    expect(await screen.findByRole('region', {name: 'Server panel of switch'})).toBeInTheDocument()
    expect(screen.queryByTestId('terminal')).toBeNull()
    expect(screen.getByRole('tab', {name: /switch \(Panel\)/, selected: true})).toBeInTheDocument()
    expect(await screen.findByText(/up 41d 0h/)).toBeInTheDocument()
    expect(be.state.calls.filter(c => c[0] === 'server.open')).toHaveLength(1)
  })

  it('Access host in a server panel opens a terminal on the same host in a new tab, and the panel stays', async () => {
    const be = setup({hosts: [host({id: 'h1', label: 'switch', hostname: '10.0.0.2', telnet_enabled: true, telnet_port: 23} as never)]})
    await unlock(be)
    await userEvent.dblClick(hostCard('switch'))
    await userEvent.click(screen.getByRole('radio', {name: /Panel/}))
    await userEvent.click(screen.getByRole('button', {name: 'Continue'}))
    await screen.findByRole('region', {name: 'Server panel of switch'})
    await userEvent.click(screen.getByRole('button', {name: /Access host/}))
    expect(await screen.findByTestId('terminal')).toHaveAttribute('data-host', 'h1') // no protocol question: SSH straight away
    expect(screen.getByRole('tab', {name: /^switch$/, selected: true})).toBeInTheDocument()
    expect(screen.getByRole('tab', {name: /switch \(Panel\)/})).toBeInTheDocument()
  })

  it('Shell on a pod opens a new terminal tab on the same host that is to type the kubectl exec line', async () => {
    localStorage.setItem('vutty.k8s.context.h1', 'prod-cluster')
    const be = setup({hosts: [host({id: 'h1', label: 'switch', hostname: '10.0.0.2', telnet_enabled: true, telnet_port: 23} as never)]})
    await unlock(be)
    await userEvent.dblClick(hostCard('switch'))
    await userEvent.click(screen.getByRole('radio', {name: /Panel/}))
    await userEvent.click(screen.getByRole('button', {name: 'Continue'}))
    await screen.findByRole('region', {name: 'Server panel of switch'})
    await screen.findByText(/up 41d 0h/)
    await userEvent.click(screen.getByRole('tab', {name: 'Kubernetes'}))
    await userEvent.click(await screen.findByRole('tab', {name: 'Pods'}))
    const row = (await screen.findByText('redis-0')).closest('tr') as HTMLElement
    await userEvent.click(within(row).getByRole('button', {name: 'Shell'}))
    const term = await screen.findByTestId('terminal')
    expect(term).toHaveAttribute('data-host', 'h1')
    expect(term).toHaveAttribute('data-initial', be.state.k8s.shell)
    expect(screen.getByRole('tab', {name: /switch · redis-0/, selected: true})).toBeInTheDocument()
    expect(screen.getByRole('tab', {name: /switch \(Panel\)/})).toBeInTheDocument() // the panel stays
    localStorage.clear()
  })

  it('Close on the protocol screen closes the tab', async () => {
    const be = setup({hosts: [host({id: 'h1', label: 'switch', telnet_enabled: true} as never)]})
    await unlock(be)
    await userEvent.dblClick(hostCard('switch'))
    await userEvent.click(screen.getByRole('button', {name: /^Close$/}))
    expect(screen.queryByRole('radiogroup')).toBeNull()
    expect(screen.queryByRole('tab', {name: /switch/})).toBeNull()
  })
})

describe('App snippets', () => {
  beforeEach(() => { typed.text.length = 0; typed.ready = true })
  const snip = {id: 'sn1', label: 'Disk', script: 'df -h\nuptime'}

  it('creates a snippet from the Snippets page', async () => {
    const be = setup()
    await unlock(be)
    await userEvent.click(screen.getByRole('button', {name: 'Snippets'}))
    await userEvent.click(screen.getByRole('button', {name: 'New snippet'}))
    await userEvent.type(screen.getByLabelText('Snippet label'), 'Uptime')
    await userEvent.type(screen.getByLabelText('Script'), 'uptime')
    await userEvent.click(screen.getByRole('button', {name: 'Save'}))
    expect(await screen.findByText('Uptime')).toBeInTheDocument()
    expect(be.state.snippets).toHaveLength(1)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('Run types the script and Enter into the focused pane of the last terminal and switches to it', async () => {
    const be = setup({snippets: [snip]})
    await unlock(be)
    await userEvent.dblClick(hostCard('web-1'))
    await userEvent.click(screen.getByRole('tab', {name: 'Vaults'}))
    await userEvent.click(screen.getByRole('button', {name: 'Snippets'}))
    await userEvent.click(await screen.findByLabelText('Run Disk'))
    expect(typed.text).toEqual(['df -h\ruptime\r'])
    expect(screen.getAllByRole('tab', {selected: true})[0]).toHaveTextContent('web-1')
  })

  it('Paste does not press Enter', async () => {
    const be = setup({snippets: [snip]})
    await unlock(be)
    await userEvent.dblClick(hostCard('web-1'))
    await userEvent.click(screen.getByRole('tab', {name: 'Vaults'}))
    await userEvent.click(screen.getByRole('button', {name: 'Snippets'}))
    await userEvent.click(await screen.findByLabelText('More actions for Disk'))
    await userEvent.click(screen.getByRole('menuitem', {name: 'Type without pressing Enter'}))
    expect(typed.text).toEqual(['df -h\ruptime'])
  })

  it('a snippet with blanks asks for them first and types the answers in (a default fills an empty box)', async () => {
    const be = setup({snippets: [{id: 's9', label: 'Tail', script: 'tail -n {{lines|50}} {{file}}'} as never]})
    await unlock(be)
    await userEvent.dblClick(hostCard('web-1'))
    await userEvent.click(screen.getByRole('tab', {name: 'Vaults'}))
    await userEvent.click(screen.getByRole('button', {name: 'Snippets'}))
    await userEvent.click(await screen.findByLabelText('Run Tail'))
    const dlg = await screen.findByRole('dialog', {name: 'Run “Tail”'})
    expect(typed.text).toEqual([]) // nothing is typed before the blanks are filled
    expect(within(dlg).getByText('lines (default: 50)')).toBeInTheDocument()
    await userEvent.type(within(dlg).getByLabelText('file'), '/var/log/syslog')
    await userEvent.click(within(dlg).getByRole('button', {name: 'Run'}))
    expect(typed.text).toEqual(['tail -n 50 /var/log/syslog\r'])
    expect(screen.queryByRole('dialog', {name: 'Run “Tail”'})).toBeNull()
  })

  it('Paste with blanks fills them without pressing Enter, and Use as written keeps the braces', async () => {
    const be = setup({snippets: [{id: 's9', label: 'Tpl', script: 'echo {{name}}'} as never]})
    await unlock(be)
    await userEvent.dblClick(hostCard('web-1'))
    await userEvent.click(screen.getByRole('tab', {name: 'Vaults'}))
    await userEvent.click(screen.getByRole('button', {name: 'Snippets'}))
    await userEvent.click(await screen.findByLabelText('More actions for Tpl'))
    await userEvent.click(screen.getByRole('menuitem', {name: 'Type without pressing Enter'}))
    let dlg = await screen.findByRole('dialog', {name: 'Paste “Tpl”'})
    await userEvent.type(within(dlg).getByLabelText('name'), 'world')
    await userEvent.click(within(dlg).getByRole('button', {name: 'Paste'}))
    expect(typed.text).toEqual(['echo world'])
    await userEvent.click(screen.getByRole('tab', {name: 'Vaults'}))
    await userEvent.click(await screen.findByLabelText('Run Tpl'))
    dlg = await screen.findByRole('dialog', {name: 'Run “Tpl”'})
    await userEvent.click(within(dlg).getByRole('button', {name: 'Use as written'}))
    expect(typed.text).toEqual(['echo world', 'echo {{name}}\r'])
  })

  it('cancelling the blanks types nothing', async () => {
    const be = setup({snippets: [{id: 's9', label: 'Tpl', script: 'echo {{name}}'} as never]})
    await unlock(be)
    await userEvent.dblClick(hostCard('web-1'))
    await userEvent.click(screen.getByRole('tab', {name: 'Vaults'}))
    await userEvent.click(screen.getByRole('button', {name: 'Snippets'}))
    await userEvent.click(await screen.findByLabelText('Run Tpl'))
    const dlg = await screen.findByRole('dialog', {name: 'Run “Tpl”'})
    await userEvent.click(within(dlg).getByRole('button', {name: 'Cancel'}))
    expect(typed.text).toEqual([])
    expect(screen.queryByRole('dialog', {name: 'Run “Tpl”'})).toBeNull()
  })

  describe('on a production host', () => {
    const prod = () => host({id: 'h1', label: 'web-1', env: 'prod'})
    async function openProd(settings?: object) {
      const be = setup({hosts: [prod()], snippets: [snip], ...(settings ? {settings: {...DEFAULT_SETTINGS, ...settings}} : {})})
      await unlock(be)
      await userEvent.dblClick(hostCard('web-1'))
      await userEvent.click(screen.getByRole('tab', {name: 'Vaults'}))
      await userEvent.click(screen.getByRole('button', {name: 'Snippets'}))
      return be
    }

    it('asks before a snippet runs, and types nothing when the answer is no', async () => {
      const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
      await openProd()
      await userEvent.click(await screen.findByLabelText('Run Disk'))
      await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1))
      expect(confirm.mock.calls[0][0]).toMatch(/Run “Disk” on the PRODUCTION host web-1\? It runs at once\./)
      expect(typed.text).toEqual([])
      confirm.mockReturnValue(true)
      await userEvent.click(await screen.findByLabelText('Run Disk'))
      await waitFor(() => expect(typed.text).toEqual(['df -h\ruptime\r']))
    })

    it('asks about a multi-line Paste too, since its lines run as they are typed', async () => {
      const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
      await openProd()
      await userEvent.click(await screen.findByLabelText('More actions for Disk'))
      await userEvent.click(screen.getByRole('menuitem', {name: 'Type without pressing Enter'}))
      await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1))
      expect(confirm.mock.calls[0][0]).toMatch(/Paste “Disk” on the PRODUCTION host web-1\? Its lines run as soon as they are typed/)
      await waitFor(() => expect(typed.text).toEqual(['df -h\ruptime']))
    })

    it('does not ask when the setting is off', async () => {
      const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
      await openProd({confirm_prod: false})
      await userEvent.click(await screen.findByLabelText('Run Disk'))
      expect(typed.text).toEqual(['df -h\ruptime\r'])
      expect(confirm).not.toHaveBeenCalled()
    })
  })

  it('refuses to run without an open terminal', async () => {
    const be = setup({snippets: [snip]})
    await unlock(be)
    await userEvent.click(screen.getByRole('button', {name: 'Snippets'}))
    await userEvent.click(await screen.findByLabelText('Run Disk'))
    expect(await screen.findByRole('status')).toHaveTextContent('Open a terminal first')
    expect(typed.text).toEqual([])
  })

  it('says nothing about a terminal that is not connected yet', async () => {
    const be = setup({snippets: [snip]})
    await unlock(be)
    await userEvent.dblClick(hostCard('web-1'))
    typed.ready = false
    await userEvent.click(screen.getByRole('button', {name: 'Run snippet'}))
    await userEvent.click(await screen.findByRole('menuitem', {name: /Disk/}).then(el => el.querySelector('button')!))
    expect(screen.queryByRole('status')).toBeNull()
    expect(typed.text).toEqual([])
  })

  it('the title-bar picker runs a snippet inside the terminal view', async () => {
    const be = setup({snippets: [snip]})
    await unlock(be)
    await userEvent.dblClick(hostCard('web-1'))
    await userEvent.click(screen.getByRole('button', {name: 'Run snippet'}))
    await userEvent.click(screen.getByRole('menuitem', {name: /Disk/}).querySelector('button')!)
    expect(typed.text).toEqual(['df -h\ruptime\r'])
  })

  it('deletes after confirmation', async () => {
    const be = setup({snippets: [snip]})
    await unlock(be)
    await userEvent.click(screen.getByRole('button', {name: 'Snippets'}))
    await userEvent.click(await screen.findByLabelText('More actions for Disk'))
    await userEvent.click(screen.getByRole('menuitem', {name: 'Delete'}))
    await waitFor(() => expect(be.state.snippets).toHaveLength(0))
  })
})

describe('App: docked panels, connect from the form, settings page, theme', () => {
  it('New host opens next to the list (same screen) and shows a draft card that follows typing', async () => {
    const be = setup()
    await unlock(be)
    await userEvent.click(screen.getByLabelText('New host'))
    const panel = await screen.findByRole('dialog', {name: 'New host'})
    expect(panel.tagName).toBe('ASIDE')
    expect(document.querySelector('.modal-back')).toBeNull()
    expect(screen.getByRole('list', {name: 'Hosts'})).toBeInTheDocument() // the list stays visible
    expect(screen.getByTestId('draft-card')).toHaveTextContent('Enter IP or Hostname…')
    await userEvent.type(screen.getByLabelText('Hostname'), 'typing.example')
    expect(screen.getByTestId('draft-card')).toHaveTextContent('typing.example')
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.queryByTestId('draft-card')).toBeNull()
  })

  it('Connect in the New host panel saves the host and opens a terminal tab', async () => {
    const be = setup({hosts: []})
    await unlock(be)
    await userEvent.click(screen.getByLabelText('New host'))
    await userEvent.type(screen.getByLabelText('Hostname'), 'web.example')
    await userEvent.click(within(screen.getByRole('dialog', {name: 'New host'})).getByRole('button', {name: 'Connect'}))
    await waitFor(() => expect(screen.getAllByTestId('terminal')).toHaveLength(1))
    expect(be.state.hosts.map(h => h.hostname)).toEqual(['web.example'])
    expect(screen.getAllByRole('tab', {selected: true})[0]).toHaveTextContent('web.example')
  })

  it('Settings is a popup over the window: the page stays behind it, and it closes again', async () => {
    const be = setup()
    await unlock(be)
    await userEvent.click(screen.getByRole('button', {name: 'Settings'}))
    const win = await screen.findByRole('dialog', {name: 'Settings'})
    expect(win.closest('.win-back')).not.toBeNull()
    expect(screen.getByRole('list', {name: 'Hosts'})).toBeInTheDocument() // the page stays behind it
    expect(screen.getByRole('button', {name: 'Settings'})).toHaveAttribute('aria-current', 'page')
    await userEvent.click(screen.getByRole('button', {name: 'Close settings'}))
    await waitFor(() => expect(screen.queryByRole('dialog', {name: 'Settings'})).toBeNull())
  })

  it('"Open in a tab" moves the popup into a Settings tab; the gear, the shortcut and Close work on that tab from then on', async () => {
    const be = setup()
    await unlock(be)
    await userEvent.click(screen.getByRole('button', {name: 'Keychain'}))
    await userEvent.click(screen.getByRole('button', {name: 'Open settings'}))
    await userEvent.click(await screen.findByRole('button', {name: 'Open settings in a tab'}))
    // the popup is gone and the tab shows the same settings as a region of its own layer
    expect(screen.queryByRole('dialog', {name: 'Settings'})).toBeNull()
    const page = await screen.findByRole('region', {name: 'Settings'})
    expect(page.closest('.pane-layer')).not.toBeNull()
    expect(screen.getByRole('tab', {name: /Settings/, selected: true})).toBeInTheDocument()
    // another tab leaves it; the gear brings the tab back (no popup, no second tab)
    await userEvent.click(screen.getByRole('tab', {name: /Vaults/}))
    expect(screen.queryByRole('region', {name: 'Settings'})).toBeNull()
    await userEvent.click(screen.getByRole('button', {name: 'Open settings'}))
    expect(await screen.findByRole('region', {name: 'Settings'})).toBeInTheDocument()
    expect(screen.queryByRole('dialog', {name: 'Settings'})).toBeNull()
    expect(screen.getAllByRole('tab', {name: /Settings/})).toHaveLength(1)
    // the shortcut goes back to the tab that was in front, and closing the tab brings the popup back as the way to open Settings
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', {key: ',', code: 'Comma', ctrlKey: true, bubbles: true, cancelable: true})) })
    await waitFor(() => expect(screen.queryByRole('region', {name: 'Settings'})).toBeNull())
    await userEvent.click(screen.getByRole('button', {name: 'Open settings'}))
    await screen.findByRole('region', {name: 'Settings'})
    await userEvent.click(screen.getByRole('button', {name: 'Close Settings'}))
    await waitFor(() => expect(screen.queryByRole('tab', {name: /Settings/})).toBeNull())
    await userEvent.click(screen.getByRole('button', {name: 'Open settings'}))
    expect(await screen.findByRole('dialog', {name: 'Settings'})).toBeInTheDocument()
  })

  it('Esc and a click on the backdrop close the popup', async () => {
    const be = setup()
    await unlock(be)
    await userEvent.click(screen.getByRole('button', {name: 'Open settings'}))
    await screen.findByRole('dialog', {name: 'Settings'})
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog', {name: 'Settings'})).toBeNull())
    await userEvent.click(screen.getByRole('button', {name: 'Open settings'}))
    await screen.findByRole('dialog', {name: 'Settings'})
    fireEvent.mouseDown(document.querySelector('.win-back') as HTMLElement)
    await waitFor(() => expect(screen.queryByRole('dialog', {name: 'Settings'})).toBeNull())
  })

  it('Cmd/Ctrl+, toggles the Settings window from anywhere, including a terminal tab', async () => {
    const be = setup()
    await unlock(be)
    await userEvent.dblClick(hostCard('web-1'))
    await userEvent.keyboard('{Control>},{/Control}')
    expect(await screen.findByRole('dialog', {name: 'Settings'})).toBeInTheDocument()
    await userEvent.keyboard('{Control>},{/Control}')
    await waitFor(() => expect(screen.queryByRole('dialog', {name: 'Settings'})).toBeNull())
  })

  it('the gear button in the title bar opens Settings', async () => {
    const be = setup()
    await unlock(be)
    await userEvent.click(screen.getByRole('button', {name: 'Open settings'}))
    expect(await screen.findByRole('dialog', {name: 'Settings'})).toBeInTheDocument()
  })

  it('a terminal theme chosen in Settings is applied to the terminals', async () => {
    const be = setup()
    await unlock(be)
    await userEvent.click(screen.getByRole('button', {name: 'Settings'}))
    await userEvent.click(await screen.findByRole('tab', {name: 'Terminal'}))
    await userEvent.click(await screen.findByRole('radio', {name: 'Dracula'}))
    await waitFor(() => expect(be.state.settings.terminal_theme).toBe('dracula'))
    expect(screen.getByTestId('term-preview')).toHaveStyle({background: '#282a36'})
  })

  it('theme Auto follows the OS appearance', async () => {
    const be = setup({settings: {...DEFAULT_SETTINGS, theme: 'auto'}})
    ;(globalThis as any).setSystemDark(false)
    await unlock(be)
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe('light'))
    act(() => (globalThis as any).setSystemDark(true))
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe('dark'))
  })

  it('after a vault reset the unlock screen becomes the create form', async () => {
    const be = setup()
    await userEvent.click(await screen.findByRole('button', {name: 'Forgot password?'}))
    await userEvent.type(screen.getByLabelText('Type RESET to confirm'), 'RESET')
    await userEvent.click(screen.getByRole('button', {name: 'Erase vault and start over'}))
    expect(await screen.findByRole('form', {name: 'Create vault'})).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('old vault was erased')
    void be
  })
})

describe('App: panels belong to the page they were opened on', () => {
  const panelOpen = (name: string) => screen.queryByRole('dialog', {name})

  it('New host closes when you move to another screen', async () => {
    const be = setup()
    await unlock(be)
    await userEvent.click(screen.getByLabelText('New host'))
    expect(await screen.findByRole('dialog', {name: 'New host'})).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', {name: 'Keychain'}))
    expect(panelOpen('New host')).toBeNull()
    await userEvent.click(screen.getByRole('button', {name: 'Hosts'}))
    expect(panelOpen('New host')).toBeNull() // and it does not come back
    expect(screen.queryByTestId('draft-card')).toBeNull()
  })

  it('New group and New snippet close on page change too', async () => {
    const be = setup()
    await unlock(be)
    await userEvent.click(screen.getByRole('button', {name: 'More ways to add hosts'}))
    await userEvent.click(screen.getByRole('menuitem', {name: 'New group'}))
    expect(await screen.findByRole('dialog', {name: 'New group'})).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', {name: 'Snippets'}))
    expect(panelOpen('New group')).toBeNull()
    await userEvent.click(screen.getByLabelText('New snippet'))
    expect(await screen.findByRole('dialog', {name: 'New snippet'})).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', {name: 'Port Forwarding'}))
    expect(panelOpen('New snippet')).toBeNull()
  })

  it('opening a terminal closes the panel instead of leaving it behind', async () => {
    const be = setup()
    await unlock(be)
    await userEvent.click(screen.getByLabelText('New host'))
    expect(await screen.findByRole('dialog', {name: 'New host'})).toBeInTheDocument()
    await userEvent.dblClick(hostCard('web-1'))
    await userEvent.click(screen.getByRole('tab', {name: 'Vaults'}))
    expect(panelOpen('New host')).toBeNull()
  })

  it('the + tab leaves the Vaults page, so an open panel closes like on any other move', async () => {
    const be = setup()
    await unlock(be)
    await userEvent.click(screen.getByLabelText('New host'))
    await userEvent.type(screen.getByLabelText('Hostname'), 'keep.me')
    await userEvent.click(screen.getByLabelText('New connection'))
    expect(screen.queryByLabelText('Hostname')).toBeNull()
    expect(screen.getByRole('tab', {name: 'New Tab', selected: true})).toBeInTheDocument()
  })
})

describe('App: the SFTP tab next to Vaults', () => {
  it('is there from the start, right after Vaults, with no close button, and starts on "Connect to host"', async () => {
    const be = setup()
    await unlock(be)
    const tabs = screen.getAllByRole('tab').map(t => t.textContent?.trim())
    expect(tabs.slice(0, 2)).toEqual(['Vaults', 'SFTP'])
    expect(screen.queryByRole('button', {name: /^Close SFTP/})).toBeNull()
    await userEvent.click(screen.getByRole('tab', {name: 'SFTP'}))
    expect(await screen.findByTestId('sftp')).toHaveAttribute('aria-label', 'SFTP')
    expect(screen.getByText('Connect to host')).toBeInTheDocument()
    expect(screen.getByRole('region', {name: 'Local'})).toBeInTheDocument()
    expect(screen.getByRole('button', {name: 'Split right'})).toBeDisabled()
    await userEvent.click(screen.getByRole('tab', {name: 'Vaults'}))
    await userEvent.click(screen.getByRole('tab', {name: 'SFTP'}))
    expect(screen.getAllByTestId('sftp')).toHaveLength(1) // the same tab, not another one
  })

  it('Ctrl+Shift+S opens SFTP and Ctrl+Shift+H goes back to Vaults', async () => {
    const be = setup()
    await unlock(be)
    const key = (k: string, code: string) => act(() => { window.dispatchEvent(new KeyboardEvent('keydown', {key: k, code, ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true})) })
    key('S', 'KeyS')
    expect(await screen.findByTestId('sftp')).toBeVisible()
    expect(screen.getByRole('tab', {name: 'SFTP'})).toHaveAttribute('aria-selected', 'true')
    key('H', 'KeyH')
    await waitFor(() => expect(screen.getByRole('tab', {name: 'Vaults'})).toHaveAttribute('aria-selected', 'true'))
  })

  it('the + adds a host as one more tab in the Remote header (the same host again too), each closable', async () => {
    const be = setup()
    await unlock(be)
    await userEvent.click(screen.getByRole('tab', {name: 'SFTP'}))
    const remote = () => screen.getAllByRole('region', {name: 'Remote'}).at(-1)!
    await userEvent.click(within(remote()).getByRole('button', {name: 'Select host'}))
    await userEvent.click(within(remote()).getByRole('button', {name: 'Connect to web-1'}))
    await waitFor(() => expect(be.state.calls.some(c => c[0] === 'sftp.open' && c[1] === 'h1')).toBe(true))
    // add the same host again, then another: three tabs inside the pane, one SFTP tab in the app
    await userEvent.click(await screen.findByRole('button', {name: 'Add host'}))
    await userEvent.click(within(screen.getByRole('dialog', {name: 'Select host'})).getByRole('button', {name: 'Connect to web-1'}))
    await waitFor(() => expect(within(screen.getByRole('tablist', {name: 'Remote hosts'})).getAllByRole('tab')).toHaveLength(2))
    await userEvent.click(await screen.findByRole('button', {name: 'Add host'}))
    await userEvent.click(within(screen.getByRole('dialog', {name: 'Select host'})).getByRole('button', {name: 'Connect to db-1'}))
    const strip = () => within(screen.getByRole('tablist', {name: 'Remote hosts'}))
    await waitFor(() => expect(strip().getAllByRole('tab')).toHaveLength(3))
    expect(strip().getAllByRole('tab').map(t => t.textContent)).toEqual(['web-1', 'web-1', 'db-1'])
    expect(strip().getAllByRole('tab')[2]).toHaveAttribute('aria-selected', 'true')
    expect(screen.getAllByTestId('sftp')).toHaveLength(1)
    // switch back to the first, close the last
    await userEvent.click(strip().getAllByRole('tab')[0])
    expect(strip().getAllByRole('tab')[0]).toHaveAttribute('aria-selected', 'true')
    await userEvent.click(strip().getByRole('button', {name: 'Close db-1'}))
    await waitFor(() => expect(strip().getAllByRole('tab')).toHaveLength(2))
  })

  it('Ctrl+W on the SFTP screen closes the host tab showing in the Remote pane, never the SFTP tab itself', async () => {
    const be = setup()
    await unlock(be)
    await userEvent.click(screen.getByRole('tab', {name: 'SFTP'}))
    const remote = () => screen.getAllByRole('region', {name: 'Remote'}).at(-1)!
    await userEvent.click(within(remote()).getByRole('button', {name: 'Select host'}))
    await userEvent.click(within(remote()).getByRole('button', {name: 'Connect to web-1'}))
    await userEvent.click(await screen.findByRole('button', {name: 'Add host'}))
    await userEvent.click(within(screen.getByRole('dialog', {name: 'Select host'})).getByRole('button', {name: 'Connect to db-1'}))
    const strip = () => within(screen.getByRole('tablist', {name: 'Remote hosts'}))
    await waitFor(() => expect(strip().getAllByRole('tab')).toHaveLength(2))
    const w = () => act(() => { window.dispatchEvent(new KeyboardEvent('keydown', {key: 'w', code: 'KeyW', ctrlKey: true, bubbles: true, cancelable: true})) })
    w()
    await waitFor(() => expect(strip().getAllByRole('tab')).toHaveLength(1))
    expect(strip().getByRole('tab')).toHaveTextContent('web-1')
    w()
    expect(await screen.findByText('Connect to host')).toBeInTheDocument()
    w() // nothing left to close: the SFTP tab stays
    expect(screen.getByRole('tab', {name: 'SFTP'})).toHaveAttribute('aria-selected', 'true')
  })

  it('connects to a host chosen inside the tab: Select host, then the host (a card has no SFTP button)', async () => {
    const be = setup()
    await unlock(be)
    expect(screen.queryByRole('button', {name: /^SFTP /})).toBeNull()
    await userEvent.click(screen.getByRole('tab', {name: 'SFTP'}))
    const pane = await screen.findByRole('region', {name: 'Remote'})
    await userEvent.click(within(pane).getByRole('button', {name: 'Select host'}))
    await userEvent.click(within(pane).getByRole('button', {name: 'Connect to web-1'}))
    await waitFor(() => expect(be.state.calls.some(c => c[0] === 'sftp.open' && c[1] === 'h1')).toBe(true))
    expect(screen.getByTestId('sftp')).toHaveAttribute('aria-label', 'SFTP web-1')
    // change host and pick another one in the same tab
    const remote = () => screen.getByRole('region', {name: 'Remote'}) // a new element once connected
    await userEvent.click(await within(remote()).findByRole('button', {name: 'Change host'}))
    await userEvent.click(within(remote()).getByRole('button', {name: 'Select host'}))
    await userEvent.click(within(remote()).getByRole('button', {name: 'Connect to db-1'}))
    await waitFor(() => expect(be.state.calls.some(c => c[0] === 'sftp.open' && c[1] === 'h2')).toBe(true))
    expect(screen.getAllByTestId('sftp')).toHaveLength(1)
  })

  it('closing the last terminal goes back to Vaults, not to the SFTP tab; Ctrl+W on the SFTP tab does nothing', async () => {
    const be = setup()
    await unlock(be)
    await userEvent.dblClick(hostCard('web-1'))
    await userEvent.click(screen.getByRole('button', {name: /^Close web-1/}))
    await waitFor(() => expect(screen.queryAllByTestId('terminal')).toHaveLength(0))
    expect(screen.getByRole('tab', {name: 'Vaults', selected: true})).toBeInTheDocument()
    await userEvent.click(screen.getByRole('tab', {name: 'SFTP'}))
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', {key: 'w', code: 'KeyW', ctrlKey: true, bubbles: true, cancelable: true})) })
    expect(screen.getByRole('tab', {name: 'SFTP', selected: true})).toBeInTheDocument()
  })

  it('snippets still go to the last terminal, never to the SFTP tab', async () => {
    typed.text.length = 0
    typed.ready = true
    const be = setup({snippets: [{id: 'sn1', label: 'Disk', script: 'df -h'}]})
    await unlock(be)
    await userEvent.dblClick(hostCard('db-1'))
    await userEvent.click(screen.getByRole('tab', {name: 'Vaults'}))
    await userEvent.click(screen.getByRole('tab', {name: 'SFTP'}))
    await screen.findByTestId('sftp')
    await userEvent.click(screen.getByRole('tab', {name: 'Vaults'}))
    await userEvent.click(screen.getByRole('button', {name: 'Snippets'}))
    await userEvent.click(await screen.findByLabelText('Run Disk'))
    expect(typed.text).toEqual(['df -h\r'])
    expect(screen.getAllByRole('tab', {selected: true})[0]).toHaveTextContent('db-1')
  })
})

describe('App: full screen', () => {
  it('marks the page while the window is in full screen, so the room for the window buttons goes', async () => {
    const be = setup()
    await unlock(be)
    be.system.isFullscreen = async () => true
    act(() => { window.dispatchEvent(new Event('resize')) })
    await waitFor(() => expect(document.documentElement.dataset.fullscreen).toBe('true'), {timeout: 1500})
    be.system.isFullscreen = async () => false
    act(() => { window.dispatchEvent(new Event('resize')) })
    await waitFor(() => expect(document.documentElement.dataset.fullscreen).toBe('false'), {timeout: 1500})
  })
})

describe('App: the system it runs on', () => {
  it('marks the page with the system, so a Mac gets the top bar that is as tall as the toolbar the window buttons sit in', async () => {
    const platform = vi.spyOn(navigator, 'platform', 'get')
    for (const [name, os] of [['MacIntel', 'mac'], ['Win32', 'other'], ['Linux x86_64', 'other']] as const) {
      platform.mockReturnValue(name)
      const {unmount} = render(<Providers be={makeFake()}><App /></Providers>)
      await waitFor(() => expect(document.documentElement.dataset.os, name).toBe(os))
      unmount()
    }
    platform.mockRestore()
  })
})

describe('App: keyboard shortcuts', () => {
  const press = (init: KeyboardEventInit) => act(() => { window.dispatchEvent(new KeyboardEvent('keydown', {bubbles: true, cancelable: true, ...init})) })

  it('a two-step shortcut runs on the second key; a wrong key or Esc cancels it', async () => {
    const be = setup({settings: {...DEFAULT_SETTINGS, shortcuts: {open_settings: 'Mod+K S'}}})
    await unlock(be)
    press({key: 'k', code: 'KeyK', ctrlKey: true})
    expect(screen.getByRole('status')).toHaveTextContent('Waiting for the next key')
    press({key: 's', code: 'KeyS'})
    expect(await screen.findByRole('dialog', {name: 'Settings'})).toBeInTheDocument()
    expect(screen.queryByText(/Waiting for the next key/)).toBeNull()
    press({key: ',', code: 'Comma', ctrlKey: true}) // the old default is gone: nothing happens
    press({key: 'k', code: 'KeyK', ctrlKey: true})
    press({key: 'Escape', code: 'Escape'})
    expect(screen.queryByText(/Waiting for the next key/)).toBeNull()
    press({key: 'k', code: 'KeyK', ctrlKey: true})
    press({key: 'x', code: 'KeyX'}) // not the second step of any shortcut
    expect(screen.queryByText(/Waiting for the next key/)).toBeNull()
  })

  it('the default combo opens and closes Settings', async () => {
    const be = setup()
    await unlock(be)
    press({key: ',', code: 'Comma', ctrlKey: true})
    expect(await screen.findByRole('dialog', {name: 'Settings'})).toBeInTheDocument()
    press({key: ',', code: 'Comma', ctrlKey: true})
    await waitFor(() => expect(screen.queryByRole('dialog', {name: 'Settings'})).toBeNull())
  })

  it('a customised combo works and the old one no longer does', async () => {
    const be = setup({settings: {...DEFAULT_SETTINGS, font_family: 'monospace', shortcuts: {open_settings: 'Alt+S'}}})
    await unlock(be)
    press({key: ',', code: 'Comma', ctrlKey: true})
    expect(screen.queryByRole('dialog', {name: 'Settings'})).toBeNull()
    press({key: 's', code: 'KeyS', altKey: true})
    expect(await screen.findByRole('dialog', {name: 'Settings'})).toBeInTheDocument()
  })

  it('lock vault returns to the unlock screen', async () => {
    const be = setup()
    await unlock(be)
    press({key: 'l', code: 'KeyL', ctrlKey: true})
    expect(await screen.findByRole('form', {name: 'Unlock vault'})).toBeInTheDocument()
  })

  it('zoom shortcuts change and reset the interface zoom', async () => {
    const be = setup()
    await unlock(be)
    press({key: '=', code: 'Equal', ctrlKey: true})
    await waitFor(() => expect(be.state.settings.zoom).toBe(110))
    press({key: '-', code: 'Minus', ctrlKey: true})
    press({key: '-', code: 'Minus', ctrlKey: true})
    await waitFor(() => expect(be.state.settings.zoom).toBe(90))
    press({key: '0', code: 'Digit0', ctrlKey: true})
    await waitFor(() => expect(be.state.settings.zoom).toBe(100))
  })

  it('the suggestion shortcut turns command suggestions off and on and says which', async () => {
    const be = setup()
    await unlock(be)
    expect(be.state.settings.suggest).toBe(true)
    press({key: 'g', code: 'KeyG', ctrlKey: true, shiftKey: true})
    await waitFor(() => expect(be.state.settings.suggest).toBe(false))
    expect(await screen.findByText('Command suggestions off')).toBeInTheDocument()
    press({key: 'g', code: 'KeyG', ctrlKey: true, shiftKey: true})
    await waitFor(() => expect(be.state.settings.suggest).toBe(true))
    expect(await screen.findByText('Command suggestions on')).toBeInTheDocument()
  })

  it('next/previous tab cycle through Vaults and the open tabs; close tab does not ask', async () => {
    const be = setup()
    await unlock(be)
    await userEvent.dblClick(hostCard('web-1'))
    await userEvent.dblClick(hostCard('db-1'))
    expect(screen.getAllByRole('tab', {selected: true})[0]).toHaveTextContent('db-1')
    press({key: 'Tab', code: 'Tab', ctrlKey: true})
    expect(screen.getByRole('tab', {name: 'Vaults', selected: true})).toBeInTheDocument()
    press({key: 'Tab', code: 'Tab', ctrlKey: true, shiftKey: true})
    expect(screen.getAllByRole('tab', {selected: true})[0]).toHaveTextContent('db-1')
    const confirm = vi.spyOn(window, 'confirm')
    press({key: 'w', code: 'KeyW', ctrlKey: true})
    await waitFor(() => expect(screen.getAllByTestId('terminal')).toHaveLength(1))
    expect(confirm).not.toHaveBeenCalled()
    confirm.mockRestore()
  })

  it('does nothing while a new shortcut is being recorded', async () => {
    const be = setup()
    await unlock(be)
    const {capture} = await import('./lib/shortcuts/shortcuts')
    capture.active = true
    try {
      press({key: 'l', code: 'KeyL', ctrlKey: true})
      expect(screen.queryByRole('form', {name: 'Unlock vault'})).toBeNull()
    } finally { capture.active = false }
  })
})

describe('App: settings saved by another window', () => {
  it('picks up settings saved by another window (zoom, theme)', async () => {
    const be = setup()
    await unlock(be)
    const zoom = vi.spyOn(document.documentElement.style, 'setProperty') // jsdom drops the zoom property itself
    be.state.settings = {...be.state.settings, zoom: 130}
    act(() => be.emit('bridge:changed', 'SettingsService'))
    await waitFor(() => expect(zoom).toHaveBeenCalledWith('zoom', '1.3'))
    zoom.mockRestore()
  })

  it('reloads the data after another window changed the vault or sync', async () => {
    const be = setup()
    await unlock(be)
    expect(screen.queryByText('synced-host', {selector: '.label'})).toBeNull()
    be.state.hosts.push(host({id: 'h9', label: 'synced-host'}))
    act(() => be.emit('bridge:changed', 'SyncService'))
    expect(await screen.findByText('synced-host', {selector: '.label'})).toBeInTheDocument()
  })
})


describe('App: confirmations are in-app dialogs (a desktop webview has no confirm())', () => {
  async function setupWithDialogs(extra: Parameters<typeof makeFake>[0] = {}) {
    const {ConfirmProvider} = await import('./lib/ui/Confirm')
    const be = makeFake({hosts: [host({id: 'h1', label: 'web-1'}), host({id: 'h2', label: 'db-1'})], ...extra})
    render(<Providers be={be}><ConfirmProvider><App /></ConfirmProvider></Providers>)
    return be
  }

  it('with "Confirm before closing a tab" on, closing a tab asks in the app, and Cancel keeps it', async () => {
    const native = vi.spyOn(window, 'confirm')
    const be = await setupWithDialogs({settings: {...DEFAULT_SETTINGS, font_family: 'monospace', confirm_tab_close: true}})
    await unlock(be)
    await userEvent.dblClick(hostCard('web-1'))
    await userEvent.click(screen.getByRole('button', {name: /^Close web-1/}))
    const dlg = await screen.findByRole('alertdialog', {name: 'Confirm'})
    expect(dlg).toHaveTextContent('Close "web-1"?')
    await userEvent.click(within(dlg).getByRole('button', {name: 'Cancel'}))
    expect(screen.getAllByTestId('terminal')).toHaveLength(1)
    expect(native).not.toHaveBeenCalled()
  })

  it('closing the Settings tab never asks, even with "Confirm before closing a tab" on (no connection ends)', async () => {
    const be = await setupWithDialogs({settings: {...DEFAULT_SETTINGS, font_family: 'monospace', confirm_tab_close: true}})
    await unlock(be)
    await userEvent.click(screen.getByRole('button', {name: 'Open settings'}))
    await userEvent.click(await screen.findByRole('button', {name: 'Open settings in a tab'}))
    await screen.findByRole('region', {name: 'Settings'})
    await userEvent.click(screen.getByRole('button', {name: 'Close Settings'}))
    await waitFor(() => expect(screen.queryByRole('tab', {name: /Settings/})).toBeNull())
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('deleting a group asks with what is inside and deletes its hosts and groups too', async () => {
    const be = await setupWithDialogs({groups: [{id: 'g1', name: 'prod', sort_order: 0}, {id: 'g2', name: 'edge', parent_id: 'g1', sort_order: 0}],
      hosts: [host({id: 'h1', label: 'web-1', group_id: 'g1'}), host({id: 'h2', label: 'db-1', group_id: 'g2'}), host({id: 'h3', label: 'lab-1'})]})
    await unlock(be)
    await userEvent.click(screen.getByLabelText('Delete group prod'))
    const dlg = await screen.findByRole('alertdialog')
    expect(dlg).toHaveTextContent('Delete group "prod" with 2 hosts and 1 group below it? The hosts are deleted too')
    await userEvent.click(within(dlg).getByRole('button', {name: 'Delete'}))
    await waitFor(() => expect(be.state.groups).toHaveLength(0))
    expect(be.state.hosts.map(x => x.id)).toEqual(['h3'])
  })

  it('closing a tab (when asked for) and deleting a host use the same in-app dialog', async () => {
    const native = vi.spyOn(window, 'confirm')
    const be = await setupWithDialogs({settings: {...DEFAULT_SETTINGS, font_family: 'monospace', confirm_tab_close: true}})
    await unlock(be)
    await userEvent.dblClick(hostCard('web-1'))
    await userEvent.click(screen.getByRole('button', {name: /^Close web-1/}))
    await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', {name: 'Close tab'}))
    await waitFor(() => expect(screen.queryAllByTestId('terminal')).toHaveLength(0))
    await userEvent.click(screen.getByRole('tab', {name: 'Vaults'}))
    await userEvent.click(screen.getByLabelText('More actions for db-1'))
    await userEvent.click(screen.getByRole('menuitem', {name: 'Delete'}))
    await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', {name: 'Delete'}))
    await waitFor(() => expect(be.state.hosts.map(h => h.id)).toEqual(['h1']))
    expect(native).not.toHaveBeenCalled()
  })
})

describe('App: server type', () => {
  it('the icon changes as soon as the first connection reveals the server type', async () => {
    const be = setup()
    await unlock(be)
    const tile = () => hostCard('web-1').closest('.host')!.querySelector('.tile') as HTMLElement
    expect(tile()).not.toHaveAttribute('data-os')
    be.state.hosts[0] = {...be.state.hosts[0], os: 'debian'}
    act(() => be.emit('hosts:changed', 'h1'))
    await waitFor(() => expect(tile()).toHaveAttribute('data-os', 'debian'))
    expect(tile()).toHaveAttribute('title', expect.stringContaining('Debian'))
  })
})

describe('App: Terminal and Serial on the Hosts page', () => {
  it('Terminal opens a tab on this computer', async () => {
    const be = setup()
    await unlock(be)
    await userEvent.click(screen.getByRole('button', {name: 'Terminal'}))
    const term = await screen.findByTestId('terminal')
    expect(term).toHaveAttribute('data-host', 'local')
    expect(screen.getAllByRole('tab', {selected: true})[0]).toHaveTextContent('Local')
  })

  it('Serial opens a docked panel, then a tab for the port at that speed', async () => {
    const be = setup()
    await unlock(be)
    await userEvent.click(screen.getByRole('button', {name: 'Serial'}))
    const panel = await screen.findByRole('dialog', {name: 'Serial'})
    expect(panel.tagName).toBe('ASIDE')
    await userEvent.selectOptions(await within(panel).findByLabelText('Baud rate'), '9600')
    await userEvent.click(within(panel).getByRole('button', {name: 'Connect'}))
    const term = await screen.findByTestId('terminal')
    expect(term).toHaveAttribute('data-host', 'serial:/dev/cu.usbserial-1410@9600')
    expect(screen.getAllByRole('tab', {selected: true})[0]).toHaveTextContent('cu.usbserial-1410')
    expect(screen.queryByRole('dialog', {name: 'Serial'})).toBeNull()
  })
})

describe('App: Hosts toolbar order', () => {
  it('New host with its caret, then Terminal and Serial', async () => {
    const be = setup()
    await unlock(be)
    const bar = document.querySelector('.toolbar') as HTMLElement
    expect(Array.from(bar.querySelectorAll('button')).map(b => b.getAttribute('aria-label'))).toEqual(['New host', 'More ways to add hosts', 'Terminal', 'Serial', 'Sort', 'View', 'Filter by tag'])
  })
})

describe('App: tab names', () => {
  const tabTitles = () => screen.getAllByRole('tab').map(t => t.textContent?.trim()).filter(x => x && x !== 'Vaults' && x !== 'SFTP')

  it('a second tab on the same host is numbered, and a closed tab frees its number', async () => {
    const be = setup()
    await unlock(be)
    await userEvent.dblClick(hostCard('web-1'))
    await userEvent.click(screen.getByRole('tab', {name: 'Vaults'}))
    await userEvent.dblClick(hostCard('web-1'))
    await userEvent.click(screen.getByRole('tab', {name: 'Vaults'}))
    await userEvent.dblClick(hostCard('web-1'))
    expect(tabTitles()).toEqual(['web-1', 'web-1 (2)', 'web-1 (3)'])
    await userEvent.click(screen.getByRole('button', {name: 'Close web-1 (2)'}))
    await userEvent.click(screen.getByRole('tab', {name: 'Vaults'}))
    await userEvent.dblClick(hostCard('web-1'))
    expect(tabTitles()).toEqual(['web-1', 'web-1 (3)', 'web-1 (2)'])
  })

  it('a double click renames a tab, and the new name is used when closing it', async () => {
    const be = setup()
    await unlock(be)
    await userEvent.dblClick(hostCard('web-1'))
    await userEvent.dblClick(screen.getByText('web-1', {selector: '.tab-title'}))
    const input = screen.getByLabelText('Tab name')
    await userEvent.clear(input)
    await userEvent.type(input, 'prod web{Enter}')
    expect(tabTitles()).toEqual(['prod web'])
    expect(screen.getByRole('button', {name: 'Close prod web'})).toBeInTheDocument()
  })

  it('an empty name is ignored, and a long one is cut to 60 characters', async () => {
    const be = setup()
    await unlock(be)
    await userEvent.dblClick(hostCard('web-1'))
    await userEvent.dblClick(screen.getByText('web-1', {selector: '.tab-title'}))
    await userEvent.clear(screen.getByLabelText('Tab name'))
    await userEvent.keyboard('{Enter}')
    expect(tabTitles()).toEqual(['web-1'])
    await userEvent.dblClick(screen.getByText('web-1', {selector: '.tab-title'}))
    await userEvent.clear(screen.getByLabelText('Tab name'))
    await userEvent.type(screen.getByLabelText('Tab name'), 'x'.repeat(80))
    await userEvent.keyboard('{Enter}')
    expect(tabTitles()[0]).toHaveLength(60)
  })

  it('local terminals and serial ports are numbered too', async () => {
    const be = setup()
    await unlock(be)
    await userEvent.click(screen.getByRole('button', {name: 'Terminal'}))
    await userEvent.click(screen.getByRole('tab', {name: 'Vaults'}))
    await userEvent.click(screen.getByRole('button', {name: 'Terminal'}))
    expect(tabTitles()).toEqual(['Local', 'Local (2)'])
  })
})

describe('App: Known Hosts and Logs pages', () => {
  it('the navigation opens them', async () => {
    const be = setup({knownHosts: [{host: 'web.example.com', key_type: 'ssh-ed25519', fingerprint: 'SHA256:abc'}], logs: [{id: 1, at: '2026-10-28T14:32:10Z', kind: 'connect', message: 'Connected to web', ok: true}]})
    await unlock(be)
    await userEvent.click(screen.getByRole('button', {name: 'Known Hosts'}))
    expect(await screen.findByText('web.example.com')).toBeInTheDocument()
    expect(screen.getByRole('button', {name: 'Known Hosts'})).toHaveAttribute('aria-current', 'page')
    await userEvent.click(screen.getByRole('button', {name: 'Logs'}))
    expect(await screen.findByText('Connected to web')).toBeInTheDocument()
    expect(screen.getByRole('button', {name: 'Logs'})).toHaveAttribute('aria-current', 'page')
  })
})

describe('App: Telnet', () => {
  it('the Telnet button of a host opens a tab on telnet:<host>, numbered like any other', async () => {
    const be = setup({hosts: [host({id: 'h1', label: 'switch', telnet_enabled: true, telnet_port: 23} as never)]})
    await unlock(be)
    const openTelnet = async () => {
      await userEvent.click(screen.getByLabelText('More actions for switch'))
      await userEvent.click(screen.getByRole('menuitem', {name: /Telnet/}))
    }
    await openTelnet()
    expect(await screen.findByTestId('terminal')).toHaveAttribute('data-host', 'telnet:h1')
    expect(screen.getAllByRole('tab', {selected: true})[0]).toHaveTextContent('switch (Telnet)')
    await userEvent.click(screen.getByRole('tab', {name: 'Vaults'}))
    await openTelnet()
    expect(screen.getAllByRole('tab', {selected: true})[0]).toHaveTextContent('switch (Telnet) (2)')
  })
})

describe('App: closing a tab does not ask by default', () => {
  it('the × and the shortcut close at once, with no dialog of any kind', async () => {
    const native = vi.spyOn(window, 'confirm')
    const be = await (async () => {
      const {ConfirmProvider} = await import('./lib/ui/Confirm')
      const be = makeFake({hosts: [host({id: 'h1', label: 'web-1'})]})
      render(<Providers be={be}><ConfirmProvider><App /></ConfirmProvider></Providers>)
      return be
    })()
    await unlock(be)
    await userEvent.dblClick(hostCard('web-1'))
    await userEvent.click(screen.getByRole('button', {name: /^Close web-1/}))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    await waitFor(() => expect(screen.queryAllByTestId('terminal')).toHaveLength(0))
    expect(native).not.toHaveBeenCalled()
  })
})

describe('App: the New host caret menu', () => {
  const caret = () => screen.getByRole('button', {name: 'More ways to add hosts'})

  it('offers New group and Import; Import opens the Import / Export panel', async () => {
    const be = setup()
    await unlock(be)
    expect(screen.queryByRole('menu')).toBeNull()
    await userEvent.click(caret())
    expect(caret()).toHaveAttribute('aria-expanded', 'true')
    const menu = screen.getByRole('menu', {name: 'Add'})
    expect(within(menu).getAllByRole('menuitem').map(i => i.textContent?.trim())).toEqual(['New group', 'Import'])
    await userEvent.click(within(menu).getByRole('menuitem', {name: 'Import'}))
    expect(screen.queryByRole('menu')).toBeNull()
    expect(await screen.findByRole('dialog', {name: /Import/})).toBeInTheDocument()
  })

  it('closes on Escape and on a click elsewhere, and moves with the arrow keys', async () => {
    const be = setup()
    await unlock(be)
    await userEvent.click(caret())
    expect(screen.getByRole('menuitem', {name: 'New group'})).toHaveFocus()
    await userEvent.keyboard('{ArrowDown}')
    expect(screen.getByRole('menuitem', {name: 'Import'})).toHaveFocus()
    await userEvent.keyboard('{ArrowDown}')
    expect(screen.getByRole('menuitem', {name: 'New group'})).toHaveFocus()
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('menu')).toBeNull()
    await userEvent.click(caret())
    await userEvent.click(document.body)
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('the host card subtitle mentions telnet when the host has it', async () => {
    const be = setup({hosts: [host({id: 'h1', label: 'switch', username: 'admin', telnet_enabled: true} as never), host({id: 'h2', label: 'plain', username: 'root'})]})
    await unlock(be)
    const addr = (label: string) => hostCard(label).closest('.host')!.querySelector('.addr')!.textContent
    expect(addr('switch')).toMatch(/^ssh, telnet, admin/)
    expect(addr('plain')).toMatch(/^ssh, root/)
  })
})

describe('App: tab menu, broadcast and maximise', () => {
  const titles = () => screen.getAllByRole('tab').map(t => t.textContent?.trim()).filter(x => x && x !== 'Vaults' && x !== 'SFTP')

  it('Duplicate opens another tab on the same host right next to it, numbered, and selects it', async () => {
    const be = setup()
    await unlock(be)
    await userEvent.dblClick(hostCard('web-1'))
    await userEvent.click(screen.getByRole('tab', {name: 'Vaults'}))
    await userEvent.dblClick(hostCard('db-1'))
    fireEvent.contextMenu(screen.getByRole('tab', {name: /web-1/}))
    await userEvent.click(screen.getByRole('menuitem', {name: 'Duplicate'}))
    expect(titles()).toEqual(['web-1', 'web-1 (2)', 'db-1'])
    expect(screen.getAllByRole('tab', {selected: true})[0]).toHaveTextContent('web-1 (2)')
    expect(screen.getAllByTestId('terminal').map(t => t.getAttribute('data-host'))).toEqual(['h1', 'h1', 'h2'])
  })

  it('Split right from the menu splits that tab and shows it', async () => {
    const be = setup()
    await unlock(be)
    await userEvent.dblClick(hostCard('web-1'))
    await userEvent.click(screen.getByRole('tab', {name: 'Vaults'}))
    fireEvent.contextMenu(screen.getByRole('tab', {name: /web-1/}))
    await userEvent.click(screen.getByRole('menuitem', {name: 'Split right'}))
    expect(screen.getAllByTestId('terminal')).toHaveLength(2)
    expect(screen.getAllByRole('tab', {selected: true})[0]).toHaveTextContent('web-1')
  })

  it('Rename from the menu, then the shortcut turns Broadcast on and off', async () => {
    const be = setup()
    await unlock(be)
    await userEvent.dblClick(hostCard('web-1'))
    fireEvent.contextMenu(screen.getByRole('tab', {name: /web-1/}))
    await userEvent.click(screen.getByRole('menuitem', {name: 'Rename'}))
    await userEvent.clear(screen.getByLabelText('Tab name'))
    await userEvent.type(screen.getByLabelText('Tab name'), 'cluster{Enter}')
    expect(titles()).toEqual(['cluster'])
    await userEvent.click(screen.getByLabelText('Split right'))
    expect(document.querySelectorAll('.pane-wrap.broadcasting')).toHaveLength(0)
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', {key: 'b', code: 'KeyB', ctrlKey: true, altKey: true, bubbles: true, cancelable: true})) })
    await waitFor(() => expect(document.querySelectorAll('.pane-wrap.broadcasting')).toHaveLength(2))
    await userEvent.click(screen.getAllByRole('button', {name: 'Broadcast input'})[0])
    await waitFor(() => expect(document.querySelectorAll('.pane-wrap.broadcasting')).toHaveLength(0))
  })

  it('Maximize pane shows one pane, and closing the split pane afterwards leaves no stale zoom', async () => {
    const be = setup()
    await unlock(be)
    await userEvent.dblClick(hostCard('web-1'))
    await userEvent.click(screen.getByLabelText('Split right'))
    await userEvent.click(screen.getAllByRole('button', {name: 'Maximize pane'})[0])
    expect(Array.from(document.querySelectorAll('.pane-wrap')).filter(p => (p as HTMLElement).style.display === 'none')).toHaveLength(1)
    await userEvent.click(screen.getByRole('button', {name: 'Show all panes'}))
    expect(Array.from(document.querySelectorAll('.pane-wrap')).filter(p => (p as HTMLElement).style.display === 'none')).toHaveLength(0)
    await userEvent.click(screen.getAllByRole('button', {name: 'Maximize pane'})[1])
    // only the zoomed pane's header can be reached now: closing it ends that pane and the zoom with it
    await userEvent.click(screen.getByRole('button', {name: 'Close pane'}))
    expect(screen.getAllByTestId('terminal')).toHaveLength(1)
    expect(screen.queryByRole('button', {name: 'Show all panes'})).toBeNull()
  })
})

describe('App: the application menu bar', () => {
  // the actions of app/menu.go (MenuActions): the Go test keeps that list in step with the menu itself
  const GO_ACTIONS = ['new_host', 'new_group', 'new_terminal', 'serial', 'import', 'about', 'check_update', 'support', 'open_settings', 'close_tab', 'close_pane', 'lock_vault', 'zoom_in', 'zoom_out', 'zoom_reset',
    'broadcast_input', 'toggle_suggest', 'suggest_popup', 'split_right', 'split_down', 'duplicate_tab', 'page:hosts', 'page:keychain', 'page:forwards', 'page:snippets', 'page:sftp', 'page:knownhosts', 'page:logs']
  const menu = (be: ReturnType<typeof makeFake>, action: string) => act(() => be.emit('menu:action', action))

  it('opens the panels the File menu names', async () => {
    const be = setup()
    await unlock(be)
    menu(be, 'new_host')
    expect(await screen.findByRole('dialog', {name: 'New host'})).toBeInTheDocument()
    menu(be, 'new_group')
    expect(await screen.findByRole('dialog', {name: 'New group'})).toBeInTheDocument()
    menu(be, 'serial')
    expect(await screen.findByRole('dialog', {name: 'Serial'})).toBeInTheDocument()
    menu(be, 'import')
    expect(await screen.findByRole('dialog', {name: /Import/})).toBeInTheDocument()
  })

  it('Help → About opens the About dialog, and Check for Updates runs the check', async () => {
    const be = setup()
    await unlock(be)
    menu(be, 'about')
    expect(await screen.findByRole('dialog', {name: 'About Vutty'})).toBeInTheDocument()
    expect(await screen.findByTestId('about-version')).toHaveTextContent('1.1.0-test')
    await userEvent.click(screen.getAllByRole('button', {name: 'Close'})[0])
    menu(be, 'check_update')
    expect(await screen.findByText('You are on the latest version.')).toBeInTheDocument()
    expect(be.state.calls.some(c => c[0] === 'system.checkUpdate')).toBe(true)
  })

  it('shows an Update chip in the corner when a newer release exists, and opens the About dialog from it', async () => {
    localStorage.removeItem('vutty.update.checked')
    const be = setup()
    be.state.latest = '9.9.9'
    await unlock(be)
    const chip = await screen.findByRole('button', {name: /Update available: version 9\.9\.9/})
    await userEvent.click(chip)
    expect(await screen.findByRole('dialog', {name: 'About Vutty'})).toBeInTheDocument()
    expect(await screen.findByText(/is available/)).toBeInTheDocument()
  })

  it('no Update chip when up to date, when switched off, or when checked within the day', async () => {
    localStorage.removeItem('vutty.update.checked')
    let be = setup()
    await unlock(be)
    await waitFor(() => expect(be.state.calls.some(c => c[0] === 'system.checkUpdate')).toBe(true))
    expect(screen.queryByRole('button', {name: /Update available/})).toBeNull()
    cleanup()

    localStorage.removeItem('vutty.update.checked')
    be = setup()
    be.state.latest = '9.9.9'
    be.state.settings = {...be.state.settings, auto_update_check: false}
    await unlock(be)
    await screen.findByRole('button', {name: 'Open settings'})
    expect(be.state.calls.some(c => c[0] === 'system.checkUpdate')).toBe(false)
    cleanup()

    localStorage.setItem('vutty.update.checked', String(Date.now()))
    be = setup()
    be.state.latest = '9.9.9'
    await unlock(be)
    await screen.findByRole('button', {name: 'Open settings'})
    expect(be.state.calls.some(c => c[0] === 'system.checkUpdate')).toBe(false)
    localStorage.removeItem('vutty.update.checked')
  })

  it('asks about anonymous statistics after the unlock, only in a build with a Google Analytics stream', async () => {
    let be = setup()
    await unlock(be)
    await screen.findByRole('button', {name: 'Open settings'})
    expect(screen.queryByRole('dialog', {name: 'Share anonymous usage statistics?'})).toBeNull()
    cleanup()

    be = setup({analytics: true})
    expect(screen.queryByRole('dialog', {name: 'Share anonymous usage statistics?'})).toBeNull() // not while the vault is locked
    await unlock(be)
    await userEvent.click(await screen.findByRole('button', {name: 'No thanks'}))
    await waitFor(() => expect(be.state.settings.analytics_consent).toBe('no'))
  })

  it('Help → Support Vutty opens the Support dialog (USDT addresses only when enabled), also while the vault is locked', async () => {
    const be = setup()
    await screen.findByLabelText('Master password')
    menu(be, 'support')
    const dlg = await screen.findByRole('dialog', {name: 'Support Vutty'})
    if (SHOW_CRYPTO_DONATE) {
      expect(within(dlg).getByText(/Prefer crypto/)).toBeInTheDocument()
      expect(within(dlg).getByText('TMXXHRNG7qauoFWJKYbqEbd4FGgt3DgjBK')).toBeInTheDocument()
    } else {
      expect(within(dlg).queryByText(/Prefer crypto|USDT/)).toBeNull()
      expect(within(dlg).getByRole('button', {name: 'Support on Ko-fi'})).toBeInTheDocument()
    }
  })

  it('Help → About and Check for Updates still work while the vault is locked', async () => {
    const be = setup()
    await screen.findByLabelText('Master password') // the lock screen
    menu(be, 'about')
    expect(await screen.findByRole('dialog', {name: 'About Vutty'})).toBeInTheDocument()
    await userEvent.click(screen.getAllByRole('button', {name: 'Close'})[0])
    expect(screen.queryByRole('dialog', {name: 'About Vutty'})).toBeNull()
    menu(be, 'check_update')
    expect(await screen.findByText('You are on the latest version.')).toBeInTheDocument()
    menu(be, 'new_host') // everything else stays shut
    expect(screen.queryByRole('dialog', {name: 'New host'})).toBeNull()
  })

  it('New Terminal opens a local terminal; Duplicate, Close Tab and Close Pane act on the open tab', async () => {
    const be = setup()
    await unlock(be)
    menu(be, 'new_terminal')
    expect(await screen.findByTestId('terminal')).toHaveAttribute('data-host', 'local')
    menu(be, 'duplicate_tab')
    expect(screen.getAllByTestId('terminal')).toHaveLength(2)
    menu(be, 'split_right')
    await waitFor(() => expect(screen.getAllByTestId('terminal')).toHaveLength(3))
    menu(be, 'close_pane')
    await waitFor(() => expect(screen.getAllByTestId('terminal')).toHaveLength(2))
    menu(be, 'close_tab')
    await waitFor(() => expect(screen.getAllByTestId('terminal')).toHaveLength(1))
  })

  it('View shows the pages and the SFTP tab, and zooms', async () => {
    const be = setup()
    await unlock(be)
    menu(be, 'page:logs')
    expect(await screen.findByRole('table', {name: 'Activity'})).toBeInTheDocument()
    menu(be, 'page:knownhosts')
    expect(await screen.findByRole('list', {name: 'Known hosts'})).toBeInTheDocument()
    menu(be, 'page:sftp')
    expect(await screen.findByTestId('sftp')).toBeInTheDocument()
    menu(be, 'page:hosts')
    expect(await screen.findByRole('list', {name: 'Hosts'})).toBeInTheDocument()
    menu(be, 'zoom_in')
    await waitFor(() => expect(be.state.settings.zoom).toBe(110))
  })

  it('Settings… opens (never toggles shut) and Lock Vault locks', async () => {
    const be = setup()
    await unlock(be)
    menu(be, 'open_settings')
    expect(await screen.findByRole('dialog', {name: 'Settings'})).toBeInTheDocument()
    menu(be, 'open_settings')
    expect(screen.getByRole('dialog', {name: 'Settings'})).toBeInTheDocument()
    menu(be, 'lock_vault')
    expect(await screen.findByRole('form', {name: 'Unlock vault'})).toBeInTheDocument()
  })

  it('does nothing while the vault is locked, and ignores an unknown action', async () => {
    const be = setup()
    menu(be, 'new_host') // still on the unlock screen
    expect(screen.queryByRole('dialog', {name: 'New host'})).toBeNull()
    await unlock(be)
    menu(be, 'definitely_not_an_action')
    expect(screen.getByRole('list', {name: 'Hosts'})).toBeInTheDocument()
  })

  it('knows every action the Go menu can send', async () => {
    const be = setup()
    await unlock(be)
    for (const a of GO_ACTIONS) menu(be, a) // none of them may throw
    expect(GO_ACTIONS).toHaveLength(28)
  })
})

describe('App: terminal sidebar and new windows', () => {
  it('the sidebar sits beside a terminal only, can be hidden, and is remembered', async () => {
    const be = setup()
    await unlock(be)
    expect(screen.queryByRole('complementary', {name: 'Terminal sidebar'})).toBeNull() // not on the Vaults page
    await userEvent.dblClick(hostCard('web-1'))
    expect(await screen.findByRole('complementary', {name: 'Terminal sidebar'})).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', {name: 'Toggle sidebar'}))
    expect(screen.queryByRole('complementary', {name: 'Terminal sidebar'})).toBeNull()
    expect(localStorage.getItem('vutty.sidebar')).toBe('closed')
    await userEvent.click(screen.getByRole('button', {name: 'Toggle sidebar'}))
    expect(screen.getByRole('complementary', {name: 'Terminal sidebar'})).toBeInTheDocument()
    localStorage.removeItem('vutty.sidebar')
  })

  it('a theme picked in the sidebar is saved as the terminal theme', async () => {
    const be = setup()
    await unlock(be)
    await userEvent.dblClick(hostCard('web-1'))
    await userEvent.click(await screen.findByRole('button', {name: 'Themes and font'}))
    await userEvent.click(screen.getByRole('option', {name: /Dracula/}))
    await waitFor(() => expect(be.state.settings.terminal_theme).toBe('dracula'))
  })

  it('the Files section browses the host of the focused terminal over its own SFTP connection', async () => {
    const be = setup()
    await unlock(be)
    await userEvent.dblClick(hostCard('web-1'))
    await userEvent.click(await screen.findByRole('button', {name: 'Files (SFTP)'}))
    expect(await screen.findByRole('listbox', {name: 'Files'})).toBeInTheDocument()
    await waitFor(() => expect(be.state.calls.filter(c => c[0] === 'sftp.open').map(c => c[1])).toEqual(['h1']))
    await userEvent.click(screen.getByRole('button', {name: 'Hosts'})) // another section: the connection is let go
    await waitFor(() => expect(be.state.calls.filter(c => c[0] === 'sftp.close')).toHaveLength(1))
    localStorage.removeItem('vutty.sidebar.tab')
  })

  it('Duplicate in new window opens a window for the host of the tab', async () => {
    const be = setup()
    await unlock(be)
    await userEvent.dblClick(hostCard('web-1'))
    fireEvent.contextMenu(screen.getByRole('tab', {name: /web-1/}))
    await userEvent.click(screen.getByRole('menuitem', {name: 'Duplicate in new window'}))
    await waitFor(() => expect(be.state.calls.filter(c => c[0] === 'system.openWindow')).toEqual([['system.openWindow', 'h1', 'web-1']]))
    expect(screen.getAllByTestId('terminal')).toHaveLength(1) // this window got no extra tab
  })
})

describe('App: New host and local terminal shortcuts', () => {
  const key = (init: KeyboardEventInit) => act(() => { window.dispatchEvent(new KeyboardEvent('keydown', {bubbles: true, cancelable: true, ...init})) })

  it('Ctrl/Cmd+N opens the New host panel, Ctrl/Cmd+Shift+T a terminal on this computer', async () => {
    const be = setup()
    await unlock(be)
    key({key: 'n', code: 'KeyN', ctrlKey: true})
    expect(await screen.findByRole('dialog', {name: 'New host'})).toBeInTheDocument()
    key({key: 'T', code: 'KeyT', ctrlKey: true, shiftKey: true})
    const term = await screen.findByTestId('terminal')
    expect(term).toHaveAttribute('data-host', 'local')
    expect(screen.getAllByRole('tab', {selected: true})[0]).toHaveTextContent('Local')
  })
})

describe('App: moving a host into a group by dragging', () => {
  it('saves the host with the group and says so', async () => {
    const be = setup({groups: [{id: 'g1', name: 'Gitechvn', sort_order: 0}] as never})
    await unlock(be)
    const data: Record<string, string> = {}
    const dt = {types: [] as string[], effectAllowed: '', dropEffect: '', setData(k: string, v: string) { data[k] = v; this.types = [k] }, getData: (k: string) => data[k]}
    fireEvent.dragStart(screen.getByText('web-1', {selector: '.label'}).closest('.host')!, {dataTransfer: dt})
    const group = screen.getByRole('button', {name: 'Open group Gitechvn'})
    fireEvent.dragOver(group, {dataTransfer: dt})
    fireEvent.drop(group, {dataTransfer: dt})
    await waitFor(() => expect(be.state.hosts.find(h => h.id === 'h1')?.group_id).toBe('g1'))
    expect(await screen.findByText(/Moved web-1 to Gitechvn/)).toBeInTheDocument()
  })
})

describe('App: ask which protocol to use', () => {
  it('with the setting on, a plain host asks too; Telnet is not offered until the host has it', async () => {
    const be = setup({settings: {...DEFAULT_SETTINGS, ask_protocol: true}} as never)
    await unlock(be)
    await userEvent.dblClick(hostCard('web-1'))
    expect(screen.getByRole('radiogroup', {name: 'Protocol'})).toBeInTheDocument()
    expect(screen.getByRole('radio', {name: /SSH/})).toHaveAttribute('aria-checked', 'true')
    expect(screen.queryByRole('radio', {name: /Telnet/})).toBeNull()
    await userEvent.click(screen.getByRole('button', {name: 'Continue'}))
    expect(await screen.findByTestId('terminal')).toHaveAttribute('data-host', 'h1')
  })

  it('FTP is files, not a terminal: choosing it closes the question and opens the host (ftp:) in the SFTP tab', async () => {
    const be = setup({settings: {...DEFAULT_SETTINGS, ask_protocol: true}, hosts: [host({id: 'h1', label: 'web-1', ftp_enabled: true, ftp_port: 21, ftp_security: 'explicit'} as never)]} as never)
    await unlock(be)
    await userEvent.dblClick(hostCard('web-1'))
    await userEvent.click(screen.getByRole('radio', {name: /FTPS/}))
    await userEvent.click(screen.getByRole('button', {name: 'Continue'}))
    await waitFor(() => expect(be.state.calls.some(c => c[0] === 'sftp.open' && c[1] === 'ftp:h1')).toBe(true))
    expect(screen.queryByRole('radiogroup', {name: 'Protocol'})).toBeNull() // the question went away with its tab
    expect(screen.queryByTestId('terminal')).toBeNull()
  })

  it('RDP starts the system client for the host and closes the question; a failure is shown', async () => {
    const be = setup({settings: {...DEFAULT_SETTINGS, ask_protocol: true}, hosts: [host({id: 'h1', label: 'web-1', rdp_enabled: true, rdp_port: 3389} as never)]} as never)
    await unlock(be)
    await userEvent.dblClick(hostCard('web-1'))
    await userEvent.click(screen.getByRole('radio', {name: /RDP/}))
    await userEvent.click(screen.getByRole('button', {name: 'Continue'}))
    await waitFor(() => expect(be.state.calls.some(c => c[0] === 'hosts.openRdp' && c[1] === 'h1')).toBe(true))
    expect(screen.queryByRole('radiogroup', {name: 'Protocol'})).toBeNull()
    be.state.server.failAction = 'no app opened the .rdp file'
    await userEvent.dblClick(hostCard('web-1'))
    await userEvent.click(screen.getByRole('radio', {name: /RDP/}))
    await userEvent.click(screen.getByRole('button', {name: 'Continue'}))
    expect(await screen.findByText(/no app opened the \.rdp file/)).toBeInTheDocument()
  })

  it('Mosh is only offered for a host that has it turned on', async () => {
    const be = setup({settings: {...DEFAULT_SETTINGS, ask_protocol: true}} as never)
    await unlock(be)
    await userEvent.dblClick(hostCard('web-1'))
    expect(screen.queryByRole('radio', {name: /Mosh/})).toBeNull()
  })

  it('Mosh opens a terminal of its own for the host (mosh:<id>) and names the tab', async () => {
    const be = setup({hosts: [host({id: 'h1', label: 'web-1', mosh_enabled: true}), host({id: 'h2', label: 'db-1'})], settings: {...DEFAULT_SETTINGS, ask_protocol: true}} as never)
    await unlock(be)
    await userEvent.dblClick(hostCard('web-1'))
    const mosh = screen.getByRole('radio', {name: /Mosh/})
    expect(mosh).toHaveAttribute('aria-disabled', 'false')
    await userEvent.click(mosh)
    await userEvent.click(screen.getByRole('button', {name: 'Continue'}))
    expect(await screen.findByTestId('terminal')).toHaveAttribute('data-host', 'mosh:h1')
    expect(screen.getByRole('tab', {name: /web-1 \(Mosh\)/})).toBeInTheDocument()
  })

  it('VNC opens a tab of its own that draws the screen of the host', async () => {
    const be = setup({settings: {...DEFAULT_SETTINGS, ask_protocol: true}, hosts: [host({id: 'h1', label: 'web-1', vnc_enabled: true, vnc_port: 5900, vnc_via_ssh: true} as never)]} as never)
    await unlock(be)
    await userEvent.dblClick(hostCard('web-1'))
    await userEvent.click(screen.getByRole('radio', {name: /VNC/}))
    await userEvent.click(screen.getByRole('button', {name: 'Continue'}))
    expect(await screen.findByRole('region', {name: 'VNC of web-1'})).toBeInTheDocument()
    expect(screen.getByRole('tab', {name: /web-1 \(VNC\)/})).toBeInTheDocument()
    await waitFor(() => expect(be.state.calls.some(c => c[0] === 'vnc.open' && c[1] === 'h1')).toBe(true))
    expect(screen.queryByTestId('terminal')).toBeNull()
  })
})

describe('App: page shortcuts', () => {
  it('Ctrl/Cmd+4 goes to Snippets and Ctrl/Cmd+1 back to Hosts, from a terminal too', async () => {
    const be = setup()
    await unlock(be)
    const key = (init: KeyboardEventInit) => act(() => { window.dispatchEvent(new KeyboardEvent('keydown', {bubbles: true, cancelable: true, ...init})) })
    key({key: '4', code: 'Digit4', ctrlKey: true})
    expect(await screen.findByRole('button', {name: 'New snippet'})).toBeInTheDocument()
    await userEvent.dblClick(screen.getByRole('button', {name: 'Hosts'}) && screen.getByRole('button', {name: 'Hosts'}))
    key({key: '1', code: 'Digit1', ctrlKey: true})
    expect(await screen.findByRole('list', {name: 'Hosts'})).toBeInTheDocument()
  })
})

describe('App: an app window opened for a host', () => {
  const initial = {host_id: 'h2', title: 'db-1'}
  it('opens that host in its first tab once the vault is open, and does not open it twice', async () => {
    const be = makeFake({hosts: [host({id: 'h1', label: 'web-1'}), host({id: 'h2', label: 'db-1'})]})
    render(<Providers be={be}><App initial={initial} /></Providers>)
    await userEvent.type(await screen.findByLabelText('Master password'), be.state.password)
    await userEvent.click(screen.getByRole('button', {name: 'Unlock'}))
    expect(await screen.findByTestId('terminal')).toHaveAttribute('data-host', 'h2')
    expect(screen.getByRole('tab', {name: /db-1/, selected: true})).toBeInTheDocument()
    expect(screen.getAllByTestId('terminal')).toHaveLength(1)
    expect(screen.getByRole('tab', {name: 'Vaults'})).toBeInTheDocument() // it is the whole app: Vaults and SFTP are there
    expect(screen.getByRole('tab', {name: 'SFTP'})).toBeInTheDocument()
  })

  it('a terminal on this computer opens at once', async () => {
    const be = makeFake({hosts: []})
    render(<Providers be={be}><App initial={{host_id: 'local', title: 'Local'}} /></Providers>)
    await userEvent.type(await screen.findByLabelText('Master password'), be.state.password)
    await userEvent.click(screen.getByRole('button', {name: 'Unlock'}))
    expect(await screen.findByTestId('terminal')).toHaveAttribute('data-host', 'local')
  })
})

describe('App: dragging a tab onto a pane', () => {
  const dt = () => {
    const data: Record<string, string> = {}
    return {data, types: [] as string[], effectAllowed: '', dropEffect: '', setData(k: string, v: string) { data[k] = v; this.types = [k] }, getData: (k: string) => data[k]}
  }

  it('turns the two tabs into one tab with a split, the dragged tab joining as new sessions', async () => {
    const be = setup()
    await unlock(be)
    await userEvent.dblClick(hostCard('web-1'))
    await userEvent.dblClick(hostCard('db-1'))
    expect(screen.getAllByTestId('terminal')).toHaveLength(2)
    const before = screen.getAllByTestId('terminal') // the panes as they are now
    const t = dt()
    fireEvent.dragStart(screen.getByRole('tab', {name: /db-1/}), {dataTransfer: t})
    const first = document.querySelector('.pane-wrap')! // the pane of web-1
    fireEvent.dragOver(first, {dataTransfer: t})
    expect(first.querySelector('.drop-hint')).not.toBeNull()
    fireEvent.drop(first, {dataTransfer: t})
    await waitFor(() => expect(screen.queryByRole('tab', {name: /db-1/})).toBeNull()) // its tab is gone
    expect(screen.getByRole('tab', {name: /web-1/, selected: true})).toBeInTheDocument()
    expect(screen.getAllByTestId('terminal').map(x => x.getAttribute('data-host')).sort()).toEqual(['h1', 'h2'])
    expect(document.querySelectorAll('.divider-abs')).toHaveLength(1)
    // the same panes, not new ones: they were not taken apart and built again, so their sessions never noticed
    const after = screen.getAllByTestId('terminal')
    expect(before.every(el => after.includes(el) && document.body.contains(el))).toBe(true)
  })

  describe('a pane dragged by its header', () => {
    const heads = () => Array.from(document.querySelectorAll('.pane-head')) as HTMLElement[]
    const panesOf = () => Array.from(document.querySelectorAll('.pane-wrap')) as HTMLElement[]
    /** a drag event with a pointer position (jsdom has none) */
    const at = (kind: 'dragOver' | 'drop', el: Element, d: unknown, x: number, y: number) => {
      const e = createEvent[kind](el, {dataTransfer: d})
      Object.defineProperty(e, 'clientX', {value: x})
      Object.defineProperty(e, 'clientY', {value: y})
      fireEvent(el, e)
    }
    const open = async () => {
      const be = setup()
      await unlock(be)
      await userEvent.dblClick(hostCard('web-1'))
      await userEvent.click(screen.getByLabelText('Split right')) // web-1: two panes
      await userEvent.dblClick(hostCard('db-1')) // db-1: one pane
      await userEvent.click(screen.getByRole('tab', {name: /web-1/}))
      return {be, before: screen.getAllByTestId('terminal')}
    }
    const same = (before: HTMLElement[]) => { const after = screen.getAllByTestId('terminal'); return before.length === after.length && before.every(el => after.includes(el) && document.body.contains(el)) }

    it('onto the tab bar: it becomes a tab of its own, selected, without a reconnect', async () => {
      const {before} = await open()
      const bar = screen.getByRole('tablist', {name: 'Open tabs'})
      const t = dt()
      fireEvent.dragStart(heads()[1], {dataTransfer: t})
      fireEvent.dragOver(bar, {dataTransfer: t})
      expect(bar).toHaveClass('pane-drop')
      fireEvent.drop(bar, {dataTransfer: t})
      await waitFor(() => expect(screen.getAllByRole('tab', {name: /web-1/})).toHaveLength(2))
      expect(screen.getAllByRole('tab', {name: /web-1/}).filter(x => x.getAttribute('aria-selected') === 'true')).toHaveLength(1)
      expect(heads()).toHaveLength(0) // every tab has a single pane now
      expect(same(before)).toBe(true)
    })

    it('onto another terminal tab: it joins that tab next to its pane', async () => {
      const {before} = await open()
      const t = dt()
      fireEvent.dragStart(heads()[1], {dataTransfer: t})
      const db = screen.getByRole('tab', {name: /db-1/})
      fireEvent.dragOver(db, {dataTransfer: t})
      expect(db).toHaveClass('drop-into')
      fireEvent.drop(db, {dataTransfer: t})
      await waitFor(() => expect(screen.getByRole('tab', {name: /db-1/, selected: true})).toBeInTheDocument())
      expect(heads()).toHaveLength(2) // db-1 has two panes, web-1 one
      expect(screen.getAllByRole('tab', {name: /web-1/})).toHaveLength(1)
      expect(same(before)).toBe(true)
    })

    it('onto the side of another pane: it moves there', async () => {
      const {before} = await open()
      const [left, right] = panesOf().filter(w => w.style.display !== 'none')
      expect(Number.parseFloat(left.style.left)).toBeLessThan(Number.parseFloat(right.style.left))
      const rect = {left: 0, top: 0, width: 400, height: 200, right: 400, bottom: 200, x: 0, y: 0, toJSON() {}}
      Object.defineProperty(left, 'getBoundingClientRect', {value: () => rect})
      const t = dt()
      fireEvent.dragStart(right.querySelector('.pane-head')!, {dataTransfer: t}) // the right pane...
      at('dragOver', left, t, 20, 100)
      expect(left.querySelector('.drop-hint')).toHaveAttribute('data-side', 'left')
      at('drop', left, t, 20, 100) // ...onto the left side of the left one
      await waitFor(() => expect(Number.parseFloat(right.style.left)).toBeLessThan(Number.parseFloat(left.style.left)))
      expect(document.querySelectorAll('.divider-abs')).toHaveLength(1)
      expect(same(before)).toBe(true)
    })
  })

  it('a pane can be taken back out of the split into a tab of its own, again without a reconnect', async () => {
    const be = setup()
    await unlock(be)
    await userEvent.dblClick(hostCard('web-1'))
    await userEvent.dblClick(hostCard('db-1'))
    const t = dt()
    fireEvent.dragStart(screen.getByRole('tab', {name: /db-1/}), {dataTransfer: t})
    const first = document.querySelector('.pane-wrap')!
    fireEvent.dragOver(first, {dataTransfer: t})
    fireEvent.drop(first, {dataTransfer: t})
    await waitFor(() => expect(screen.queryByRole('tab', {name: /db-1/})).toBeNull())
    const before = screen.getAllByTestId('terminal')
    expect(screen.getAllByRole('button', {name: 'Move pane to its own tab'})).toHaveLength(2)
    await userEvent.click(within(screen.getByRole('toolbar', {name: 'Pane db-1'})).getByRole('button', {name: 'Move pane to its own tab'}))
    expect(await screen.findByRole('tab', {name: /db-1/, selected: true})).toBeInTheDocument()
    expect(screen.getByRole('tab', {name: /web-1/})).toBeInTheDocument()
    expect(document.querySelectorAll('.divider-abs')).toHaveLength(0)
    const after = screen.getAllByTestId('terminal')
    expect(before.every(el => after.includes(el) && document.body.contains(el))).toBe(true) // the same panes: no reconnect
    void be
  })
})

describe('App: ssh:// links', () => {
  // the link opens a terminal as soon as the vault is open, so the Hosts list never shows: unlock by hand
  const unlockOnly = async (be: ReturnType<typeof makeFake>) => {
    await userEvent.type(await screen.findByLabelText('Master password'), be.state.password)
    await userEvent.click(screen.getByRole('button', {name: 'Unlock'}))
  }
  const link = (over: Partial<{username: string; hostname: string; port: number}> = {}) => ({username: '', hostname: 'web.example.com', port: 22, ...over})
  const saved = () => host({id: 'h1', label: 'web-1', hostname: 'web.example.com', username: 'root'})

  it('a link that came before the vault was unlocked is asked about once it is, and a yes opens the saved host', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    const be = setup({hosts: [saved()], pendingSSHLink: link({username: 'root'})})
    await unlockOnly(be)
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1))
    expect(confirm.mock.calls[0][0]).toBe('A link wants to open web-1 (root@web.example.com). Connect?')
    await waitFor(() => expect(screen.getAllByTestId('terminal')).toHaveLength(1))
    expect(screen.getByTestId('terminal')).toHaveAttribute('data-host', 'h1')
    expect(be.state.pendingSSHLink).toBeUndefined() // taken: it will not come back
  })

  it('a no connects to nothing', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const be = setup({hosts: [saved()], pendingSSHLink: link()})
    await unlock(be)
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1))
    await new Promise(r => setTimeout(r, 30))
    expect(screen.queryAllByTestId('terminal')).toHaveLength(0)
  })

  it('an address that is not a saved host only opens the New host form, filled in: it never connects by itself', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    const be = setup({hosts: [saved()], pendingSSHLink: link({username: 'deploy', hostname: 'new.example.org', port: 2200})})
    await unlock(be)
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1))
    expect(confirm.mock.calls[0][0]).toMatch(/new\.example\.org:2200, which is not one of your hosts\. Add it as a new host\? Nothing connects until you press Connect\./)
    const dlg = await screen.findByRole('dialog', {name: 'New host'})
    expect(within(dlg).getByLabelText('Hostname')).toHaveValue('new.example.org')
    expect(within(dlg).getByLabelText('Port')).toHaveValue('2200')
    expect(within(dlg).getByLabelText('Username')).toHaveValue('deploy')
    expect(screen.queryAllByTestId('terminal')).toHaveLength(0)
    expect(be.state.calls.some(c => c[0] === 'session.open')).toBe(false)
  })

  it('a user name that differs from the saved host is a different host, not a match', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    const be = setup({hosts: [saved()], pendingSSHLink: link({username: 'someone-else'})})
    await unlock(be)
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1))
    expect(confirm.mock.calls[0][0]).toMatch(/not one of your hosts/)
    expect(screen.queryAllByTestId('terminal')).toHaveLength(0)
  })

  it('a link that arrives while the app is open is handled at once, and a link that is not a host in this list never matches by name only', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    const be = setup({hosts: [saved()]})
    await unlock(be)
    expect(confirm).not.toHaveBeenCalled()
    be.state.pendingSSHLink = link({port: 2222}) // the same name on another port is another host
    act(() => be.emit('app:open-ssh', link({port: 2222})))
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1))
    expect(confirm.mock.calls[0][0]).toMatch(/web\.example\.com:2222, which is not one of your hosts/)
  })

  it('an event while the vault is locked leaves the link for after the unlock', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    const be = setup({hosts: [saved()]})
    await screen.findByLabelText('Master password')
    be.state.pendingSSHLink = link({username: 'root'})
    act(() => be.emit('app:open-ssh', link({username: 'root'})))
    await new Promise(r => setTimeout(r, 30))
    expect(confirm).not.toHaveBeenCalled()
    expect(be.state.pendingSSHLink).toBeDefined() // still waiting
    await unlockOnly(be)
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1))
  })
})

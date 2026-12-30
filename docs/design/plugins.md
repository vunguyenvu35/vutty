<p align="center"><img src="../assets/brand/logo-mark-256.png" alt="Vutty" width="88"></p>

# Vutty — plugin system design

> Status: **Proposed**, nothing here is built · Written: 2026-12-23

## Contents

1. [What a plugin is](#1-what-a-plugin-is)
2. [How a plugin runs](#2-how-a-plugin-runs)
3. [How a plugin is developed](#3-how-a-plugin-is-developed)
4. [The manifest](#4-the-manifest)
5. [The API](#5-the-api)
6. [Permissions and approval](#6-permissions-and-approval)
7. [Isolation](#7-isolation)
8. [Changes in Vutty](#8-changes-in-vutty)
9. [Phases](#9-phases)
10. [Limits and open questions](#10-limits-and-open-questions)
11. [Decisions to review](#11-decisions-to-review)

---

## 1. What a plugin is

A plugin is a small web application (HTML, CSS, JavaScript) written by any developer and shipped as one file, `<name>-<version>.vuplugin`. A user installs it into Vutty and it appears as a feature: a page in the left navigation, or a tab in a server's Panel. Vutty is not rebuilt or restarted.

The plugin holds its own interface and logic. Everything outside itself (hosts, commands, storage, network) goes through the plugin API, which checks permissions in Go.

**Goals:** any web framework; one package for macOS, Windows and Linux; a plugin that misbehaves cannot reach the vault or Vutty's internal services.

**Not in version 1:** native executables in a package, work in the background after the view is closed, new connection protocols, plugins that call each other.

## 2. How a plugin runs

### 2.1 States

```mermaid
stateDiagram-v2
    [*] --> Disabled: install (package checked)
    Disabled --> Enabled: user approves the permissions
    Enabled --> Running: user opens a view
    Running --> Enabled: view closed, or vault locked
    Enabled --> Disabled: user switches it off
    Disabled --> [*]: uninstall
    Enabled --> NeedsReview: update asks for more
    NeedsReview --> Enabled: user approves
```

| Event | What Vutty does |
| --- | --- |
| Install | Checks the package ([2.2](#22-install)), unpacks it, saves it as *Disabled*. No plugin code runs. |
| Enable | Shows permissions and declared commands. On approval, adds the plugin's pages and tabs to the interface. |
| Open a view | Starts a runtime instance: an iframe with an instance id of its own. Each open view is a separate instance. |
| Close the view | Sends `dispose`, waits up to 1 s, removes the iframe, cancels the instance's running calls. |
| Lock the vault | Ends every instance at once and closes its connections. |
| Update | Unpacks next to the old version, then switches. If permissions, commands or domains changed, the plugin goes to *Needs review* and does not run until approved. |
| Uninstall | Ends instances, removes code and approvals. Asks separately whether to delete the plugin's stored data. |

### 2.2 Install

1. The user picks a file (phase 1) or an entry of the catalogue (phase 4).
2. Vutty checks: size limits (20 MB packed, 60 MB unpacked, 2,000 files); no absolute path, `..` or symbolic link; a valid manifest; a supported `api` version; `entry` exists.
3. For a catalogue package: the signature of the index and the checksum of the file. A package from a file is shown as *Unverified*.
4. Files go to `<data dir>/plugins/<id>/<version>/`. State and approvals go to the database.

### 2.3 Start-up

```
User opens "Redis"
  1. PluginService.OpenView(pluginId, viewId, context) → instance id + iframe URL
  2. Vutty creates the iframe
  3. SDK   → "hello"  {api}
  4. Vutty → "init"   {context, theme, language, granted permissions} + a private MessagePort
  5. SDK resolves vutty.ready; the plugin draws
```

No `hello` within 10 s shows an error with *Reload* and *Disable plugin*.

### 2.4 A call

```
plugin: vutty.commands.run('info')
  → SDK: {id: 7, method: 'commands.run', params: {...}} on the MessagePort
  → Vutty frontend: attaches the instance id that this port belongs to
  → PluginService.Call(instanceId, method, params)
       instance alive → method known → permission granted → params valid
       → confirm if needed → run → write to Logs
  ← {id: 7, result} or {id: 7, error: {code, message}}
```

The plugin never says who it is: identity comes from the port. The frontend only carries messages; the decision is made in Go.

## 3. How a plugin is developed

### 3.1 Project

```
npm create vutty-plugin@latest redis-manager

redis-manager/
├── plugin.json        manifest
├── icon.svg
├── index.html         entry
├── src/main.ts
├── locales/vi.json    optional
└── package.json       @vutty/plugin-sdk, @vutty/plugin-cli
```

### 3.2 A complete example

```ts
import {vutty} from '@vutty/plugin-sdk'

const {context} = await vutty.ready
const out = document.querySelector('#out')!

async function refresh() {
  const res = await vutty.commands.run('info', {hostId: context.hostId})
  out.textContent = res.exitCode === 0 ? res.stdout : res.stderr
}

document.querySelector('#flush')!.addEventListener('click', async () => {
  // "flush" is declared as a change: Vutty asks the user, the plugin does not have to
  await vutty.commands.run('flush', {hostId: context.hostId, params: {db: '0'}})
  await refresh()
})

vutty.onDispose(() => { /* stop timers */ })
await refresh()
```

### 3.3 The loop

| Command | What it does |
| --- | --- |
| `npm run dev` | Builds on change. In Vutty: *Settings → Plugins → Developer mode → Load folder*; the view reloads after each build. |
| `npm test` | Runs against `@vutty/plugin-sdk/mock`, a fake host with canned answers. Vutty is not needed. |
| `npx vutty-plugin validate` | Checks the manifest and package with the same rules as the installer. |
| `npx vutty-plugin pack` | Makes `redis-manager-1.0.0.vuplugin`. |

Developer mode is off by default. A plugin loaded from a folder has a *DEV* badge and passes the same permission checks as any other. The view's console output is shown in the plugin's page in Settings.

### 3.4 Publishing (phase 4)

The developer publishes the `.vuplugin` in a GitHub release and opens a pull request to the catalogue repository with its address and SHA-256. After review, the maintainer signs the index. The signing key is not the app's release key, so losing one does not expose the other.

### 3.5 Versions of the API

- `api` in the manifest is a whole number. Additions keep the number; a breaking change raises it.
- Vutty supports the current number and the one before it.
- `vutty.supports('commands.stream')` tells whether a later addition exists.

## 4. The manifest

```json
{
  "id": "io.github.someone.redis",
  "name": "Redis Manager",
  "version": "1.0.0",
  "api": 1,
  "minVutty": "1.7.0",
  "author": "Someone",
  "homepage": "https://github.com/someone/vutty-redis",
  "entry": "index.html",
  "icon": "icon.svg",
  "permissions": ["hosts.read", "commands.run", "storage"],
  "network": [],
  "commands": {
    "info": {"run": "redis-cli INFO", "mode": "read", "timeoutSec": 20},
    "flush": {
      "run": "redis-cli -n {{db}} FLUSHDB",
      "mode": "change",
      "params": {"db": "[0-9]{1,2}"}
    }
  },
  "contributes": {
    "pages": [{"id": "main", "title": "Redis"}],
    "serverPanels": [{"id": "panel", "title": "Redis"}]
  }
}
```

| Field | Rule |
| --- | --- |
| `id` | Reverse-domain, lower case, permanent |
| `version` | `major.minor.patch` |
| `commands.*.run` | Fixed text. `{{name}}` marks a parameter |
| `commands.*.params` | A regular expression (Go RE2) that must match the whole value. Every parameter needs one |
| `commands.*.mode` | `read` or `change` |
| `network` | Exact host names, no wildcards |

An unknown field is a warning; an unknown permission or contribution point is an error.

## 5. The API

Every method returns a promise. *Phase* refers to [section 9](#9-phases).

| Method | Permission | Phase |
| --- | --- | --- |
| `vutty.ready` → `{context, theme, language, permissions}` | none | 1 |
| `vutty.onDispose(fn)` | none | 1 |
| `vutty.supports(name)` | none | 1 |
| `ui.toast(text, kind)` | none | 1 |
| `ui.confirm({title, text, danger})` → `boolean` | none | 1 |
| `ui.setTitle(text)` | none | 1 |
| `ui.onThemeChange(fn)`, `ui.onLanguageChange(fn)` | none | 1 |
| `hosts.list()`, `hosts.get(id)` → `PluginHost` | `hosts.read` | 1 |
| `hosts.pick({multiple})` → the hosts the user chose | none | 1 |
| `commands.run(name, {hostId, params})` → `CommandResult` | `commands.run` | 1 |
| `storage.get(key)`, `set`, `delete`, `keys` | `storage` | 2 |
| `commands.stream(name, options, onData)` → `{stop()}` | `commands.run` | 2 |
| `commands.runRaw(text, {hostId})` → `CommandResult` | `commands.raw` | 2 |
| `terminal.insert(text)` | `terminal.insert` | 2 |
| `http.fetch(url, {method, headers, body})` | `network` + the domain in `network` | 2 |
| `secrets.set(name, value)`, `has(name)`, `delete(name)` | `secrets` | 2 |

```ts
interface PluginHost {
  id: string; label: string; hostname: string; port: number; username: string
  env: string; tags: string[]; os: string
}
interface CommandResult {
  stdout: string; stderr: string; exitCode: number; truncated: boolean; durationMs: number
}
```

- **`PluginHost` is a type of its own**, not `domain.Host`, so a field added to a host later is not given to plugins by accident.
- **`terminal.insert`** refuses line breaks and control characters, so it can never run anything.
- **`secrets`** can be written but not read back. A value is used by name in an `http.fetch` header (`{{secret:token}}`), filled in by Go. That tells the user what leaves; it does not stop the declared domain from receiving it.
- **`http.fetch`** is HTTPS only, goes through Go, re-checks the domain on every redirect, and refuses loopback and private addresses.

### Errors

| Code | Meaning |
| --- | --- |
| `permission_denied` | Not in the manifest or not granted |
| `host_not_allowed` | The user has not switched this host on for the plugin |
| `cancelled` | The user said no, or the view closed |
| `invalid_params` | A value does not match its rule |
| `connection_failed` | Vutty could not reach the host |
| `timeout`, `limit_exceeded`, `unsupported`, `internal` | As named |

A command that ends with a non-zero status is a result, not an error.

### Limits

| What | Limit |
| --- | --- |
| Calls in progress, per instance | 16 |
| Commands at a time, per host | 4 |
| Command output | 512 KB |
| Command time | 20 s by default, 120 s at most |
| Storage | 5 MB per plugin |
| One message | 1 MB |

## 6. Permissions and approval

1. **When enabling**, the user sees each permission in plain words, the exact text of every declared command, and every domain.
2. **Hosts are opt-in.** `hosts.read` shows the list; commands run only on hosts the user has switched on for that plugin. `hosts.pick()` switches on what the user chose.
3. **Declared `read` commands** run without a question.
4. **Declared `change` commands** ask every time and show the final command and the host. A *prod* host is marked in the question.
5. **`commands.raw`** asks for every new command. *Remember* covers that exact text on that host, nothing wider.

Questions are drawn by Vutty outside the iframe, with the plugin's name, so a plugin cannot answer or restyle them. `ui.confirm` is only for the plugin's own questions and never replaces them.

Every command, refusal, install and permission change goes to **Logs** with the plugin's name: the name of a declared command, never its output or parameter values.

**What this cannot promise.** Vutty cannot prove that a command marked `read` only reads, which is why its text is shown. The output of an approved command may contain secrets, and the plugin sees it.

## 7. Isolation

The main page has every Go service bound to it (`window.go`), so plugin code must never run there.

- The iframe has `sandbox="allow-scripts"` and no `allow-same-origin`, no pop-ups and no forms.
- Files come from a small loopback server with an origin different from the app's, on a random port with a random path. It serves only that plugin's folder.
- The plugin's CSP allows its own files and nothing else: `connect-src 'none'`, no remote scripts, images or fonts.
- The main page's CSP gains only a `frame-src` for the loopback address, which also keeps the iframe from navigating to a website.

### What Wails does today

Read from the source of Wails 2.17.0, not yet tried:

| System | A binding call from an iframe | Consequence |
| --- | --- | --- |
| macOS | Refused unless it comes from the main frame | Good |
| Windows | The origin of both the page and the sender is checked | Good only if the plugin has another origin |
| Linux | Only the address of the main page is checked | **An iframe could reach the internal services** |

On Linux, plugins stay switched off until one of these is proven: a view in a separate process with nothing bound (built like `vutty --window`), or a fix in Wails.

## 8. Changes in Vutty

| Where | What |
| --- | --- |
| `internal/domain/plugin` | Manifest, permissions, parameter rules. No I/O |
| `internal/pluginx` | Reads and checks packages, stores files, serves views. Added to the `archtest` lists |
| `internal/usecase/ports.go` | `PluginStore`, `PluginViewServer` |
| `internal/usecase/plugin_service.go` | Install, enable, approve, `OpenView`, `Call` |
| `internal/sqlitedb` | Tables `plugins`, `plugin_grants`, `plugin_storage`, created when missing like `clusters` |
| `main.go`, `app/bridge.go` | Register the service in both, or app windows will not have plugins |
| `frontend/src/lib/plugins/` | `PluginFrame`, the message channel, the Settings page |
| `Nav.tsx`, `layout.ts`, `ServerPanel.tsx` | Accept entries that come from plugins |
| `packages/plugin-sdk`, `packages/plugin-cli` | SDK with types and mock; create, validate, pack |

Commands reuse the SSH connection code (`connect`, `shq`). `runScript` turns a failed command into an error, so the plugin API needs a variant that returns stdout, stderr and the exit status separately.

## 9. Phases

| Phase | Content | Done when |
| --- | --- | --- |
| 0 | Isolation trial | On each supported system, a hostile test plugin fails to call `window.go`, post a raw Wails message, read the parent page, reach the network or navigate away |
| 1 | Install from a file, enable, `pages` and `serverPanels`, phase 1 API, SDK, Load folder | A sample Redis plugin is written, installed, used and removed without rebuilding Vutty |
| 2 | Storage, streams, raw commands, terminal, network, secrets | Each method has a test that calls it without its permission and is refused |
| 3 | `create-vutty-plugin`, mock, CLI, developer guide | Someone outside the project builds a plugin from the guide alone |
| 4 | Signed catalogue, updates, revocation | A changed or revoked package is refused |

## 10. Limits and open questions

- **Loopback iframe in each webview.** Loading `http://127.0.0.1` inside the app's page has to be proven in phase 0.
- **A busy plugin can slow the window.** An iframe may share the page's process. If phase 0 shows this, heavy plugins need a separate window.
- **Sync.** Should the list of installed plugins sync between computers? Proposed: not in version 1. Approvals never sync.
- **Host switch per group.** Switching hosts on one by one may be tedious for large lists.
- **Review of the catalogue.** Who reviews submissions, and how fast a bad plugin is revoked, has to be settled before phase 4.

## 11. Decisions to review

None of these is approved yet. Each is written into the sections above as proposed; changing one changes the sections named.

| # | Proposed | Alternative | What the choice costs | Sections | Decision |
| --- | --- | --- | --- | --- | --- |
| 1 | A plugin is a web app in an isolated iframe | A separate window for each plugin | The iframe feels like part of Vutty but depends on phase 0; a window isolates better and feels less built in | 2, 7 | open |
| 2 | Commands are declared in the manifest; free commands need `commands.raw` and approval one by one | Free commands under one permission | Declared commands can be read before enabling, but limit plugins that build commands as they go | 4, 5, 6 | open |
| 3 | The user switches on each host for each plugin | All hosts at once, or by group | Safer, but more clicks with many hosts | 6, 10 | open |
| 4 | Plugins are off on Linux until isolation is proven | Release on Linux with a warning | Linux users wait; otherwise a plugin there might reach the internal services | 7 | open |
| 5 | No native executables and no background work in version 1 | Allow them with a strong warning | Some plugins (monitoring, local tools) are not possible yet | 1 | open |
| 6 | Phase 0 (isolation trial) comes before any other code | Start with phase 1 | A short delay; otherwise the SDK may have to be redesigned | 9 | open |

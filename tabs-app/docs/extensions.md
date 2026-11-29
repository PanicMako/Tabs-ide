# Tabs development extensions (experimental)

The desktop implementation is an experimental format for full-workspace UI
and optional pure-computation commands. It is not
compatible with VS Code `.vsix` packages. Development builds can load either
an unpacked folder or a local `.tabsext` archive. Packaged builds reject both
local import paths and do not load previously registered development extensions.
An experimental manually initiated Exchange install path is available only
when a registry and out-of-band trust root are configured.

The repository also contains a deterministic `.tabsext` ZIP packer and bounded
archive inspector/extractor in `packages/extension-package`. This is a package
format foundation, **not** a production installer or approval system. Use:

```sh
bun packages/extension-package/src/cli.ts pack examples/hello-extension /tmp/hello.tabsext --tabs-version 1.3.17
bun packages/extension-package/src/cli.ts inspect /tmp/hello.tabsext --tabs-version 1.3.17
bun packages/extension-package/src/cli.ts validate examples/hello-extension --tabs-version 1.3.17
```

The packer refuses links and special files, path collisions, missing assets,
and oversized packages. The extractor requires an expected SHA-256 digest and
only writes to a new directory. Neither command runs extension code.

## Manifest

### Start a new tool

From `tabs-main` in a checkout with the experimental starter command:

```sh
bun packages/extension-package/src/cli.ts init ./my-tool my-publisher my-tool
```

The command creates a new folder with a zero-permission manifest, static HTML,
CSS, JavaScript, and a README. It refuses an existing destination, including
symlinks. Edit the `dist` files directly; no build step is required. Validate,
pack, and inspect using the commands above with your folder and target Tabs
version. The website's `/developers/extensions` guide covers local testing,
publisher submission, and the distinction between approval and signed publication.
Neither the CLI nor this guide enables official public publishing.

Place `tabs-extension.json` at the root of a local folder. The dependency-free
[`@tabs/extension-api`](../packages/extension-api/README.md) package exports
the public manifest and bridge types plus the current API version. New manifests
should declare `engines.api: "^1.2.0"` when using commands, `"^1.3.0"` for AI-callable commands, `"^1.4.0"` for storage migrations, or `"^1.5.0"` for read-only Git status; older v1 manifests without it remain
compatible. Tabs validates declared API compatibility at load time. See
[`examples/hello-extension`](../examples/hello-extension/README.md) for a
working example. Version 1 requires a lowercase publisher and package name,
a URL-safe semantic version of at most 128 characters, a Tabs version range,
and 1-12 full-workspace tools. Each
tool names a packaged HTML entry. Paths must be relative to the extension
root. Supported optional capabilities are `profile-storage`, `workspace-read`,
`git-status`, `network`, `credentials`, `ai-tools`, and `agent-notebook`. A `network` manifest must list 1-8 exact DNS names
in `networkHosts`; wildcards are not allowed. `credentials` requires `network`
and uses only those declared hosts. Optional `logic.entry` points to packaged
JavaScript and requires 1-8 `contributes.commands`, each with a unique ID,
label, and description. A command marked `aiCallable: true` requires the
`ai-tools` capability and an explicit grant for each project. It appears in
that project's MCP tool list and accepts one JSON object named `input`; the
host binds calls to the provider thread's current project and the desktop
rechecks enablement, grant, profile assignment, and package identity after
execution. The active extension UI may call its own command with JSON input.
Logic has no privileged host APIs; unsupported runtime and capability
declarations are rejected rather than silently ignored.
Optional `releaseNotes` is plain text (maximum 10,000 characters). Optional
`sourceUrl`, `supportUrl`, and `privacyUrl` must be HTTPS links without embedded
credentials (maximum 2,048 characters each). The Exchange displays these
publisher-supplied details alongside the supported Tabs version range and
requested capabilities. Links and release notes are informational, not a
security endorsement or installation authorization; the desktop opens links
in the system browser and renders notes as text.

The [Workspace Reader example](../examples/workspace-reader-extension/README.md)
shows storage and workspace-read capabilities with separate project grants. The
[GitHub Profile example](../examples/github-profile-extension/README.md) shows
two named account profiles using the credential broker. The
[Git Status example](../examples/git-status-extension/README.md) exercises the
project-scoped read-only Git status broker. The
[Calculator example](../examples/calculator-extension/README.md) exercises two
isolated commands from a full-workspace UI. The
[Project Companion example](../examples/project-companion-extension/README.md)
combines named profiles, project-scoped workspace reads, and a pure AI-callable
text command in one package. Its AI command receives only caller-supplied text,
not workspace or credential broker access. The
network capability also requires separate per-project consent. Its initial
bridge is `tabsExtension.network.getText(url)`: HTTPS GET only, exact declared
host, no caller headers/cookies, redirect following, or private-address DNS
answers; DNS has a five-second deadline, the whole request has a 15-second
deadline, and text responses are limited to 1 MiB. With both `network` and `credentials`
capabilities and separate project grants, an extension may call
`tabsExtension.network.getText(url, { useProfileCredential: true })` to attach a
saved Bearer token for the active account profile and exact destination host.
The extension cannot read the saved token directly. A server may still return
or reflect it in its response, so only save credentials for a service you trust.
Changing the project, grant, profile, or active view cancels in-flight requests
where possible; it cannot undo a request already delivered to the service.

The development package has no Node integration, direct network access outside the host broker,
navigation, or popups. Its files are served
from a dedicated `tabs-extension:` origin through a dedicated Electron session.
The host passes the current project and profile IDs as URL query parameters;
these are display context only, not authorization tokens.
Tabs renders a separate identity strip above the extension view with its
package ID, tool label, and registry origin or local-development source. The
extension cannot draw over that strip through its bounded native view. The
strip does not claim that a publisher is verified or that its content is safe.
Unsupported browser clients show an unavailable message instead of a blank tool.

A narrow `window.tabsExtension.storage` bridge offers `get(key)`,
`set(key, JSONValue)`, and `delete(key)` only when the manifest requests
`profile-storage` and the user grants it for that project in Settings. Tabs
binds each call to the active view's installed identity and assigned profile,
checks the project grant on every call, and limits each JSON value to 64 KiB.
This store is for non-secret data, not credentials. A shared profile
deliberately sees the same values across separately granted projects. A
project-isolated profile uses a distinct browser partition and bridge storage
namespace for each project. Choose the scope when creating a named profile;
it cannot be changed later without creating a new profile.

Packages using `profile-storage` may declare `storage.version` (1 through 16)
and a complete chain of `storage.migrations` from version 1. Each step renames
bounded top-level keys in every Tabs profile-storage document, including
project-isolated profiles. This declarative format works for UI-only tools;
extension code never receives filesystem access. A destination key that already
exists aborts the update rather than overwriting data. On first activation of
an updated Exchange or local package, Tabs saves a bounded, exact profile-storage
snapshot, runs the migrations, and restores that snapshot with the previous
package if the new view fails to load. A crash before activation completes is
recovered from the same snapshot on the next attempt. Storage-schema updates
require manual review for Exchange installs; experimental silent updates skip them.
Changed local packages must increase their package version. This mechanism
does not migrate or roll back Chromium localStorage/IndexedDB, credentials, or
extension data changed after the new view has loaded successfully.

`window.tabsExtension.workspace.readText(relativePath)` is available only when
the manifest requests `workspace-read` and the user grants it for the current
project in Profiles & Permissions. It returns a UTF-8 text file (maximum 1 MiB)
or rejects. Paths are relative to the active project's root; the extension
cannot supply a root or project ID. The server resolves the active project's
root from its own project record and rejects traversal and links outside that
root. Grants are checked before and after the broker call, so disabling the
extension, switching projects, or revoking permission invalidates an in-flight
response. With `git-status` and a separate project grant, the UI can call
`tabsExtension.git.status()` to receive only `{ branch, dirty }` for the active
project. The extension cannot choose a repository path or Git command. A
workspace without a Git repository reports an error. Workspace write and
Git mutation brokers are not yet available.
All bridges remain bound to the active extension main frame.

### Agent notebook (API 1.11)

The `agent-notebook` capability (`engines.api` `^1.11.0`) lets an extension reach
the Relay notebook that people and agents share, and hand work to an agent. Like
`git-status` it needs the user's per-project grant: Settings → Extensions →
Profiles & Permissions → "Agent notebook" (Read and write this project's Relay
items and start agent tasks in this project).

```ts
const { items } = await window.tabsExtension.notebook.list();
await window.tabsExtension.notebook.apply([
  { op: "create", kind: "todo", title: "Review the release notes" },
]);
const models = await window.tabsExtension.notebook.models();
const { threadId } = await window.tabsExtension.notebook.delegate({
  text: "Summarize the open to-dos and propose an order.",
  model: models[0]?.selection,
});
```

- `list()` returns only items of the active project and personal (project-less) items.
- `apply(ops)` writes as the user, creates into the active project by default, and
  rejects any op that touches an item of another project or creates into one. At
  most 100 ops per call.
- `models()` is a short, curated list (`{ id, label, group, selection }`) of the
  user's available provider models, the same shortlist the model picker opens with.
- `delegate({ text, model? })` starts a new agent thread in the active project
  (text at most 8,000 characters, without `model` the user's default is used) and
  resolves with its `threadId`. The message ends with the standard Relay note so
  the agent records its result in the notebook.

The extension never chooses a project. Grants are rechecked after each call, so
switching projects or revoking permission invalidates an in-flight response.

### Color themes (API 1.9)

`contributes.themes` adds up to eight palettes to Settings → Themes. A package
that only contributes themes may leave `contributes.tools` empty.

```json
"contributes": {
  "tools": [],
  "themes": [
    {
      "id": "ember",
      "label": "Ember",
      "appearance": "dark",
      "colors": {
        "background": "#140d0b",
        "foreground": "#f6e7df",
        "card": "#1f1512",
        "border": "#3a2820",
        "primary": "#ff6a3d"
      }
    }
  ]
}
```

Exactly these five colors are required, each a six-digit hex value. Tabs
derives every other surface, the editor colors and readable text colors from
them with the same engine as the built-in palette studio, so a theme cannot
hide controls, break contrast, inject CSS or load remote resources. The user's
fonts are kept. Choosing one applies it as the custom theme, which the user can
then adjust in the palette studio.

For a working package that uses a tool, a Quick Actions entry, a Command
Palette entry and two themes together, see
[`examples/workbench-extras-extension`](../examples/workbench-extras-extension).

### Command Palette entries (API 1.9)

`contributes.paletteCommands` adds up to twelve entries to the Command Palette,
each opening one of the extension's tools in the active project.

```json
"paletteCommands": [
  { "id": "open-board", "title": "Deploys: open board", "description": "See what is shipping", "keywords": ["deploy", "ship"], "tool": "board" }
]
```

- `title`: at most 80 characters. Prefix it with your extension's name so
  entries are easy to tell apart.
- `description`: optional, at most 160 characters.
- `keywords`: optional, up to eight lowercase words (letters, digits, `-`).
  The extension and tool names are always searchable too.
- `tool`: the `id` of an entry in `contributes.tools` to open, **or**
- `command` (API 1.10): the `id` of an entry in `contributes.commands` to run.
  It runs in the same disposable logic runtime as calls from the extension's
  own view, with `{}` as its input and no extra capability, for the project in
  front of the user. A string result is shown as is and anything else as JSON,
  in a short notification. Set exactly one of `tool` and `command`.

### How Tabs serves and shows extension views

- Packaged files are served over `tabs-extension://<publisher.name>/` by a
  `protocol.handle` handler that reads exact bytes from the installed package.
  Every response carries the extension Content-Security-Policy,
  `X-Content-Type-Options: nosniff` and `Cache-Control: no-store`, so the policy
  does not depend on a request hook, and development reloads always see new
  assets. Unknown file types are served as `application/octet-stream`, and
  anything outside the package (or a missing file) is a 404.
- Views follow the Tabs window zoom: their bounds and their content scale with
  the rest of the app.
- When a Tabs menu or dialog covers a view, Tabs shows a still image of the view
  until it closes, rather than an empty region. The image stays in the main
  window's memory and is discarded when the menu closes.
- The installed-extensions registry is written with a flushed temporary file
  and keeps the previous copy as a backup. If the registry is ever unreadable,
  Tabs restores the backup and keeps the damaged file for diagnosis instead of
  starting with no extensions.

### Quick Actions launcher entries (API 1.8)

An extension can add up to six entries to the Quick Actions launcher with
`contributes.quickActions`. Each entry opens one of the extension's own tools in
the active project; it is a shortcut, not a new permission, and the tool still
runs with only the capabilities the user granted. Set `engines.api` to `^1.8.0`.

```json
"contributes": {
  "tools": [{ "id": "board", "label": "Deploy board", "entry": "dist/index.html" }],
  "quickActions": [
    { "id": "open-board", "label": "Deploys", "detail": "Check what is shipping", "icon": "rocket", "tool": "board" }
  ]
}
```

- `id`: unique lowercase id within the package.
- `label`: at most 40 characters; it sits on the launcher ring and never wraps.
- `detail`: optional, at most 120 characters, shown when the entry is highlighted.
- `icon`: optional; one of `star`, `link`, `zap`, `book`, `rocket`, `bug`,
  `database`, `cloud`, `play`, `flask`, `terminal`, `browser`, `code`, `search`.
  Packaged artwork is not used here so the ring stays legible.
- `tool`: the `id` of an entry in `contributes.tools`.

Users place extension entries on the ring, in More, or hide them in
Settings → Quick Actions, like any built-in action. Entries from disabled or
revoked packages disappear. When the extension is not on for the current
project, choosing the entry explains how to turn it on.

## Enabling and profiles

In Tabs desktop development mode, open Settings > Extensions > Discover and
load the folder or a local archive. Archives are validated and extracted into
Tabs-owned versioned storage; importing a newer archive for the same ID keeps
the previous extracted version on disk and retains assignments and profiles.
The package is registered once locally. Installed settings
can show it in every project or in selected projects. A global extension can
be hidden for individual projects. Named profiles isolate the extension's
browser storage, with a default profile and optional per-project override.
The same named shared profile may deliberately be shared between projects,
while a project-isolated profile keeps data separate even if assigned to both.
Installed settings can disable an extension independently of those project
choices. Disabling closes its active view and removes its toolbar tools, but
keeps assignments, profiles, permissions, and data for re-enabling. A revoked
version cannot be re-enabled.

Account credentials are configured in Profiles & Permissions, stored encrypted
by Electron's OS-backed safe storage, and never persisted in ordinary profile
storage. On Linux, Tabs refuses credential storage if Electron selects the
insecure `basic_text` backend. Shared profiles use one credential per declared
host; project-isolated profiles use a separate credential per project and host.
Normal updates retain credentials. Uninstall removes packaged code and project
assignments. For installations with a complete storage inventory, the user can
separately choose to retain named profiles, credentials, and data or delete
Tabs-managed local profile data. Deletion clears each recorded Electron partition
and scoped bridge storage, then removes retained profile names and saved
credentials. It is not secure erasure of backups or disk history. If clearing fails,
the extension stays installed so the user can retry. Older installations with
uninventoried flat-hash data may only retain data; Tabs does not claim it can
completely delete what it cannot enumerate. Retained data restores profiles
when the same source identity is reinstalled. Exchange browser partitions and bridge
storage include the registry origin in their identity, so a same-named package
from another registry cannot inherit the retained data. Local archives are also
separate from unpacked development folders. New installs write non-secret
storage under an extension-scoped directory and record browser partitions
before creating a view. Older flat-hash storage can still be read by older
installations, but cannot be completely inventoried. Their data-deletion choice
remains unavailable pending an explicit migration.

## Installing from a trusted Exchange

In a packaged Tabs desktop build, open **Settings -> Labs -> Extensions**.
The official Tabs Exchange is ready automatically: its public signing root is
bundled with the desktop release and pinned to the operator's certificate.
Choose **Install**, review requested access, and confirm installation. Enable the
extension for the projects where you want it to appear. No connection files,
account, or token are needed for the public marketplace.

The certificate bootstraps TUF verification; signed metadata, expiry, rollback,
package digests, and permission review are still enforced. Later root rotations
follow the existing verified TUF chain, keeping the same trust identity.

For a custom registry, open the **Marketplace settings** menu at the top right.
Import the desktop connection settings and public `root.json` obtained from your
registry operator's Release studio, then confirm the exact origin. Never import
the private signing backup. Existing saved connections and environment-managed
registries take precedence over the bundled official configuration. Custom origins
never inherit the official certificate. Private registry read credentials remain
optional and are kept separately in the OS-backed vault.

For environment-managed deployments, set `TABS_EXCHANGE_ORIGIN` to the HTTPS origin of an Exchange deployment and
provision these desktop environment variables independently of its catalog:

- `TABS_EXCHANGE_TRUST_ROOT_PATH`: absolute path to an independently verified
  TUF `root.json` file.
- `TABS_EXCHANGE_TRUST_ROOT_SHA256`: lowercase SHA-256 digest of that exact file.
- `TABS_EXCHANGE_TRUST_ID`: stable lowercase identifier for this registry's
  trust lineage, such as `official` for a future official root. Do not change
  it on routine root rotation because the client stores rollback-protected
  metadata under this identity.

Desktop never derives installation trust from catalog responses. Without a
saved or environment-managed trust root, discovery remains read-only. With a
trusted connection, **Review & install** refreshes signed TUF
metadata, downloads and validates the exact signed package, and presents its
manifest and requested capabilities for a separate confirmation. Installation
does not run or enable a new extension automatically. The installed identity
includes the registry origin; a same-named package from another registry
cannot silently replace it. Packaged builds can load these verified packages
after restart, while development-only imports remain unavailable there.
Installed settings can check one Exchange extension for a newer compatible,
approved release. The version list is informational: Tabs matches the candidate
to fresh signed metadata before offering Review update, then uses the same
package download and consent flow. The installer rejects downgrades and a
changed digest for an already installed version, including if the installed
version changes while an update review is open.
Desktop also checks for signed, compatible updates after startup and every six
hours. By default it shows an update hint in Installed settings and never
downloads or activates an update in the background. Operators with an
independently provisioned TUF trust root may opt into experimental silent
updates with `TABS_EXCHANGE_AUTOMATIC_UPDATES=true`. This applies only an
approved, compatible update with no new capability or network host, while its
view is inactive and no manual review is open. A pinned, disabled, revoked,
or not-yet-enabled extension is skipped. Tabs rechecks signed metadata and the
installed package identity immediately before activation, keeps the prior
verified package for rollback, and never silently grants new access. The
setting does not make the experimental Exchange a production release channel.
Failed metadata refreshes clear stale update hints; opening a review always
repeats signed verification.
An Exchange extension can be pinned in Installed settings. Pinning persists
across restarts and reviewed updates, suppresses background update checks and
hints for that extension, but keeps manual Check for updates and Review update
available. It does not bypass registry revocation checks.

This is an experimental flow, not a production-ready release channel. Desktop checks
installed Exchange versions against fresh signed metadata at startup, every
minute, after system resume, and in the background when opening an installed tool. A version missing from signed targets, or
whose signed digest changed, is persistently marked revoked: its active view
closes, toolbar contributions disappear, and Settings explains the status.
On HTTPS registries with a configured trust root, signed-publication events
also prompt a fresh status and update check. These unsigned events only wake
the client; pinned TUF metadata still determines trust, and minute polling
continues when the event connection is unavailable.
Opening an already verified installed version uses its saved approval and never
waits for registry access. Known revoked versions remain blocked. Failed refreshes,
including expired or invalid metadata, preserve the last known installed status
and are logged for diagnosis. They cannot authorize a new install or update;
those operations still require current valid signed metadata. A newly published
revocation takes effect after a successful signed check, including while a tool
is already open. Revocation is checked every minute, including
while a view is active, rather than continuously. A newly installed Exchange or
local-package update retains the previous package and assignment until its first view loads,
including across an app restart. A failed first load restores that package
and the pre-update Tabs profile-storage snapshot. Browser storage and failures
after first load are not covered by this rollback. When a renderer crashes after
first load, the host detaches and closes the failed view and surfaces an
accessible error in the tool surface with a safe retry affordance, ensuring stale
events cannot affect another project or tool.

## Not yet supported

Do not distribute this development format to users. Local archives do not have
publisher identity verification, approval, revocation, or authenticated
updates. An experimental Exchange API, scan worker, and publisher portal now
exist; see [Exchange development status](exchange.md). Publishing is disabled
by default. Set `TABS_EXCHANGE_ORIGIN` in a development desktop process to
display compatible approved catalog listings; the registry origin must use
HTTPS. Catalog entries are not trusted installation
metadata and cannot authorize an install alone. The
production update/revocation lifecycle, workspace write broker,
persistent background runtime, privileged AI tools, and full account OAuth flows
are not implemented. Those features require additional security and lifecycle
work before a public extension ecosystem can be enabled.

## Optional logic runtime spike

The desktop tree contains an `extensionLogicSpike` runtime used by optional
pure-computation commands. Explicitly granted pure commands can also be
advertised through the desktop MCP session. The Codex provider path is wired
through the authenticated MCP endpoint. Claude's SDK receives the same
thread-scoped configuration. ACP providers receive it only when they advertise
HTTP MCP support; native ACP diagnostics omit the session credential and raw
protocol traffic for that session. Mock-agent tests cover this wiring, while
live Claude and ACP-provider verification remain pending. Start a new provider
session after granting AI tools so it refreshes its MCP tool list. Each call runs one synchronous
`run(input)` invocation in a fresh Node worker hosting QuickJS-in-WASM. Its
QuickJS runtime has an 8 MiB heap limit, a 512 KiB stack limit, and an inner
deadline interrupt; the trusted caller also has an outer deadline that
terminates a stuck worker. Input and output are JSON-only and bounded, and the
guest receives no Node, network, Tabs bridge, or filesystem API. Tests cover
infinite loops, memory exhaustion, explicit cancellation, a worker blocked
outside QuickJS, worker crash/recovery, and oversized data. The desktop build
emits the worker as a separate runtime asset.

This path does not establish that arbitrary packages are safe or provide a
persistent extension background API. Privileged broker calls require separate
identity and project-grant binding, async execution semantics, packaged runtime
verification across platforms, resource measurements under sustained load, and
a dynamic AI-tool integration test with each supported provider.

## Real Electron smoke test

Run `bun run test:extension-smoke` from `apps/desktop` on a host that can launch
Electron. The test creates a temporary user-data directory, packages the hello
extension, loads it in a real `WebContentsView`, exercises renderer isolation,
protocol and network boundaries, profile browser-storage separation, and crash
re-activation. It reports a single renderer-process working-set sample and
startup timings; these are observations, not performance budgets. The host
window is synthetic, so this test does not verify the Tabs React retry UI,
desktop-to-live-Exchange installation, or production packaging.

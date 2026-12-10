# Tabs IDE Architecture and Context

This document provides a comprehensive overview of the Tabs IDE application architecture to help agents quickly understand the codebase. Future agents should keep this document updated as the system evolves.

## High-Level Architecture

Tabs IDE is a minimal web GUI and desktop application for using coding agents (like Codex and Claude). It is built as a **Turborepo monorepo** managed by **Bun**, featuring a strict separation between the client-side UI, the backend server, and shared contracts.

### Monorepo Structure

The repository is divided into `apps/` (runnable applications) and `packages/` (shared libraries).

#### Applications (`apps/`)

- **`apps/web`**: The main frontend React application.
  - **Stack**: React, Vite, Tailwind CSS, Zustand (state management).
  - **Role**: Renders the session UX, workspace shell, conversation/event streams, and embedded browser views. It connects to the local server via WebSocket.
  - **Key Components**: `WorkspaceShell` (the main IDE layout), `DesktopBrowserTool` (embedded browser for webviews), terminal emulators, and chat interfaces.

- **`apps/server`**: The backend Node.js WebSocket server.
  - **Role**: Wraps the Codex app-server (via JSON-RPC over stdio), serves the compiled React web app locally, and manages provider sessions.
  - **Tech**: Node.js, WebSockets, `effect` library for robust async and error handling.

- **`apps/desktop`**: The Electron application wrapper.
  - **Role**: Packages the `server` and `web` apps into a native desktop experience and hosts the Code-OSS desktop workbench. Manages native OS integrations, project-scoped editor views, system menus, and file system access.

- **`apps/marketing`**: The public-facing landing page/website.

#### Shared Packages (`packages/`)

- **`packages/contracts`**: The single source of truth for types and schemas.
  - **Role**: Contains `effect/Schema` definitions and TypeScript contracts for provider events, WebSocket protocols, and model/session types.
  - **Rule**: _Keep this package schema-only — absolutely no runtime logic._

- **`packages/shared`**: Shared runtime utilities.
  - **Role**: Consumed by both server and client applications (e.g., git utilities).
  - **Rule**: Uses explicit subpath exports (e.g., `@t3tools/shared/git`) — no barrel index (`index.ts`).

- **`packages/client-runtime`**: Shared frontend logic.
  - **Role**: Shared runtime code specifically for clients (e.g., sharing React hooks or API clients across web and mobile/desktop).

- **`packages/effect-acp` & `packages/effect-codex-app-server`**:
  - **Role**: Integrations with the Agent Communication Protocol (ACP) and Codex app servers, heavily utilizing the `effect` ecosystem for functional programming patterns.

### Thread-scoped computer use

The composer sends a selected browser tab, device, terminal, or project tool through the existing file-attachment path. A surface reference names its environment, project, thread, and resource. Opening a reference resolves the live instance. Granting control is a separate user gesture. Native window attachments use the server’s window picker and thread grant. Opening a sent window attachment resolves the original grant before asking the platform to activate that window.

### Thread history startup

The web renderer shares a thread-detail subscription between sidebar prefetch and the open chat. A bounded IndexedDB cache stores recent Tabs projections by environment and thread alongside the server event sequence. The renderer can paint saved messages while the server replays from that sequence. Approval and runtime controls read the live projection after the server confirms synchronization or returns a fresh snapshot.

For an eligible browser page, the desktop keeps a local bookmark bound to the original installation, browser partition, project, tab and thread. Chat carries an opaque ID. A human can reopen the verified address after a restart while the original logical tab still exists. A verified screenshot draft uses the existing transfer ID and checks the saved digest against the live draft on re-entry. Sensitive pages use the original tab’s session-scoped history reference. Opening either reference does not issue a browser grant.

The browser workflow journal also stores lifecycle watches. A server worker restores them and polls only a desktop advertising the matching thread, tab and browser partition. The desktop requires its live page grant for every sample. Monitoring reads status and can refresh an explicitly chosen background draft. Submitted receipts resolve an uncertain dispatch in the journal, and a watch ends at its verified goal stage.

Provider tools in `apps/server/src/mcp/toolkits/` resolve the caller from the MCP invocation context. Browser calls pass through `PreviewAutomationBroker` to the desktop host, which checks tab, partition, ownership, page scope and takeover before input. The device service binds the packaged agent-device launcher to the live provider session, host and device through a revocable local proxy. A screenshot transfer joins those two paths with one approved destination and a digest receipt. A guarded browser submission requires one human approval for the reviewed draft and button. The desktop checks that button, its form destination and the breakpoint before using the approval. The workflow journal reserves the submission before dispatch and reconciles it with visible draft evidence after reconnect. Chat carries the workflow ID and verified stage. On click, the original desktop resolves the journal record for that thread and rechecks the draft in the saved browser tab and profile.

Project browser Quick Actions store reviewed selectors, parameters and a visible result. Device comparison saves its first difference and any stable frames under the original thread and run. The Device panel locates the latest saved result. Chat tool results carry a run and step reference to the original frames. Live device control requires a fresh comparison after restart. Comparison takeover binds live input to the authenticated Tabs session and the approved device. Android waits for the device hub’s action response. iOS rechecks the simulator’s display geometry for pointer gestures and waits for the packaged simulator helper to confirm input. Native window adapters report supported operations and recheck the selected window’s identity and geometry before input. The [computer-use demo](../docs/computer-use-demo.md) documents the fixtures and live platform coverage.

## Core Technologies

- **Package Manager**: Bun (`bun install`, `bun run dev:desktop`)
- **Build System**: Turborepo (`turbo.json`)
- **Frontend**: React, Vite, Zustand (Store)
- **Backend**: Node.js, Electron (Desktop)
- **Functional Core**: `effect` (Effect-TS) is used extensively in backend and shared packages for schema validation, dependency injection, and concurrency.

## Core Engineering Principles

1. **Performance & Reliability First**: Keep behavior predictable under load and during failures (e.g., session restarts, reconnects, partial streaming). Choose correctness and robustness over short-term convenience.
2. **Shared Logic**: Extract duplicate logic into `packages/shared` or `packages/client-runtime`. Don't take shortcuts by adding local logic if it belongs in a shared module.
3. **No Native UI**: Do not use native browser popups (`window.confirm`, `window.alert`, `window.prompt`). Always use custom UI components like the `useConfirm` hook.
4. **Testing**: Maintain test suite correctness using `vitest` (`bun run test`). Do not leave failing tests.

## Local Development Flow

- Start the desktop app: `bun run dev:desktop`
- The `dev-runner.ts` script orchestrates Turborepo to start the Vite dev server (`apps/web`), the backend WebSocket server (`apps/server`), and the Electron host (`apps/desktop`).

_Note to Agents: When architectural changes are made (e.g., new packages, major state management shifts), you MUST update this file to ensure future agents have accurate context._

## Native Code-OSS Embedding

The desktop app has one Code-OSS runtime path: the compiled Electron desktop renderer loaded from
`tabs-code-oss` over `vscode-file://`. There is no Remote Extension Host web server, served
workbench URL, loopback editor port, or `vscode-remote` filesystem transport.

The Tabs React workspace remains the top-level Electron window and owns the project tabs, tool
toolbar (`Code`, `Agents`, `Server`, provider tools, `Git`, and `Browser`), settings, and other
platform chrome. Code-OSS is not a replacement top-level window: selecting the `Code` tool mounts
the active project's native Code-OSS `WebContentsView` inside the Code surface, and leaving the tool
hides that view while preserving its project session.

- `apps/desktop/src/nativeCodeHostMain.ts` is the Tabs-owned boundary to compiled Code-OSS main
  process modules. It constructs the Electron IPC server and registers extension-host starter,
  local filesystem, utility-process worker, local PTY, external-terminal, workspace, menubar,
  webview, and native MCP discovery channels.
- The extension host and PTY host are Electron utility processes. Code-OSS transfers their
  `MessagePort` connections through Electron IPC, matching the native desktop architecture.
- `apps/desktop/src/codeHostManager.ts` owns the Code-tool per-project sessions: a persistent Electron partition,
  `WebContentsView`, workspace file URI, profile/state roots, configuration IPC channel, bounds/focus,
  recreation, storage flush, and disposal. Each view is registered with the native main backend so
  its extension host can be addressed by webContents ID.
- `Schemas.file` operations use the renderer's `DiskFileSystemProvider` backed by the main-process
  `localFilesystem` channel. They do not pass through the Tabs WebSocket backend.
- `TABS_CODE_OSS_BUILD_DIR` can override runtime discovery with a compiled `tabs-code-oss` root.
  Runtime selection does not support HTTP entries or a web-server fallback.
- **Packaged App Runtime Packaging**: Production desktop installers (`.dmg`, `.exe`, `.AppImage`) are
  self-contained fat bundles containing `tabs-code-oss` inside `Resources/tabs-code-oss` (macOS) or
  `resources/tabs-code-oss` (Linux/Windows). Standard releases never ship as thin installers requiring
  on-demand downloads.
- **Development Resolution**: In local development (`bun run dev:desktop`), the Code-OSS runtime always
  resolves from the sibling `tabs-code-oss` checkout (or `TABS_CODE_OSS_BUILD_DIR`). It never triggers
  on-demand downloads from GitHub release assets. Required compiled assets are `preload.js`,
  `workbench-dev.html`, `nls.messages.json`, and `product.json`.

## Testing Workspace Architecture

Testing is a project-scoped feature spanning the shared contracts, local server, React workspace,
Electron browser host, and built-in Code workbench integration.

- `packages/contracts/src/testing.ts` and `packages/contracts/src/ws.ts` define the Testing API and
  long-running operation inputs. All calls carry the top-level Tabs project ID.
- `apps/server/src/testing/` owns the additive SQLite schema, sanitized accessibility capture,
  Locator Library, page-object artifacts, workbook/story reconciliation, generation, execution,
  healing, and reporting. The Locator Library is canonical; generated Playwright page objects are
  immutable derived artifacts linked to exact locator versions.
- `apps/web/src/components/WorkspaceShell.tsx` hosts the Testing workflow. Locator-first is the
  default when no explicit project preference exists and the server flag is enabled. Classic
  discovery remains available under Advanced and is the kill-switch fallback.
- Desktop Testing preview sessions reuse the project-isolated Electron browser host partition via
  a dedicated `testing:<projectId>` session ID. Browser-only clients fall back to an iframe and the
  server-managed Playwright path where framing is unavailable.
- `apps/server/src/testing/testInventory.ts` statically indexes Playwright test files without
  executing repository code. The built-in `tabs-workbench-integration` extension observes VS Code
  `TestItem` state when that proposed API is available; live editor state takes precedence in the
  merged inventory.

Captured URLs, accessibility names, semantic context, generated code, prompts, and logs cross the
Testing sanitization boundary before persistence. Authentication cookies and credentials remain in
the project-scoped browser profile and are not written to Testing records.


## Workspace enhancements (November 2026)

- Conversation windows reuse the existing Electron pop-out host and authenticated WebSocket
  transport. `conversationPopout=true` selects the full app bootstrap and a single `ChatView`,
  bypassing the main shell and split-layout preferences. Closing a renderer does not issue an
  orchestration stop/delete command. Docking forwards the original environment/thread route to
  the main window through trusted desktop IPC. Client preferences refresh across windows through
  the storage event; server state remains authoritative through the existing streams.
- `apps/server/src/workspaceMaintenance.ts` inventories registered Git worktrees and exact
  application-owned cleanup candidates. `workspaceCompatibilityHandlers.ts` exposes scoped
  `storage.inspect`, `storage.clean`, `worktrees.inspect`, and `worktrees.remove` RPCs. Removal
  takes the existing workspace lease, checks project/thread/provider-session/terminal references,
  and delegates to the existing Git implementation with force disabled. Branches remain intact.
  Missing checkouts support metadata-only removal. Older Git for Windows is refused by this
  manual removal path because of the upstream junction handling issue.
- Manual storage cleanup accepts identity-bound candidate IDs rather than filesystem paths.
  Current logs, linked files, browser exports, conversations and repositories are retained.
  Automatic log retention continues through `storageCleanup.ts` and unified server settings.
- `apps/web/src/components/quick-actions/` separates the action catalog, ordering/search/position
  functions, invocation host, and five presentation models. WorkspaceShell supplies execution
  against its existing project, browser-tool, agent-draft and navigation actions. Settings reuse
  the same executor for live previews. Preferences use the unified client settings schema;
  invocation uses the existing keybindings system and a native menu accelerator for embedded
  editor/browser focus. The overlay participates in native surface suspension.
- `scripts/workspace-enhancements-smoke.mjs` connects over CDP to an already-running, isolated
  Electron test instance. It refuses ordinary application data. Run it with Node, following the
  environment setup in the implementation guide. Turbo passes the isolated Electron profile
  environment variable through to desktop development processes.

# Embedded Code-OSS production-readiness audit

Date: 2026-09-09

## VS Code 1.151.1 sync (2026-12-19)

- The [Microsoft release](https://github.com/microsoft/vscode/releases/tag/1.151.1) advances the embedded editor from `c1c08d4bc39acf595a956a93846b9cd257d466af` (1.150.0) to `5333c1dd678257d8b3d71cbd683e0923ad2d3d0d` (1.151.1). The replay retains all previous fork paths, including the embedded Copilot setup card. The additional upstream test file covers the Tabs secondary sidebar.
- Three conflicts required review. The Copilot manifest and its lockfile importer retain `dotenv` and `source-map-support` in production with the new upstream dependencies. Utility processes preserve upstream window attribution and deliver their ports to the correct embedded WebContents.
- The adapter covers all 126 native methods. It discards telemetry assignments and registers one extension lock service for all workbenches. Reload, teardown and renderer loss release held locks and cancel queued requests for the affected view. Frame navigation and fragment changes leave the lock intact.
- In embedded projects the secondary switcher appears when more than one view container is visible, including when extensions register before the title area exists. Standalone windows retain the upstream hidden activity bar behavior.
- The installer stages the Marketplace verifier binary from the target package. Checked macOS arm64, macOS x64, Linux x64 and Windows x64 executable formats and a universal macOS merge. The Apple Silicon binary ran and rejected an unreadable test package. The final payload checks require noVNC and its license, the lock service, the verifier and the macOS container wrapper.
- Node 24.22.3 and pnpm 12.26.0 passed frozen installs, client and production compilation, client typechecking and hygiene across 16,237 files. All 39 product extension tasks, Copilot 0.79.0 and 140 media checks passed. Focused runs passed 816 Chromium tests, 426 Node tests (11 pending), 78 build tests and seven upstream lock tests. Six more checks exercised the compiled service through the Tabs window adapter and the Code-OSS IPC proxy.
- The local Apple Silicon DMG passed disk image and ad hoc signature verification. The mounted bundle contained all 53 native host imports. Its app archive, manifests, workbench, verifier wrapper and lock service matched the updater ZIP byte for byte. A Node probe resolved all 58 exports with Electron APIs stubbed. The real compiled extension host reached Ready under Node from the mounted image. Agent coordination, storage, ZIP streaming and cancellation checks passed. These probes do not cover an interactive desktop launch, a signed-in Marketplace installation or an in-app upgrade.

## VS Code 1.150.0 sync

- The embedded runtime moves from `fd90a6deb021003d28f232fd2199a70348aa3d28` to `c1c08d4bc39acf595a956a93846b9cd257d466af`. The three-way replay preserves Tabs' workbench patches and adopts the upstream file additions, moves, and removals.
- Upstream removed `setWindowAgentsMode`. The Tabs adapter and contract test cover the remaining 125 methods. The updated Agents window `chatTip` source uses the existing string-handling path.
- Copilot 0.78 uses the platform package declared by the root `@microsoft/copilot-sdk`. The desktop artifact and CI checks verify the bundled extension and that platform runtime. Tabs bundles `dotenv` and `source-map-support` into the extension because the upstream built-in packaging step omits the external packages.
- The Electron bootstrap and preload code are unchanged upstream. The patched webview retains both the upstream size preservation on release and Tabs' embedded corner handling.
- macOS arm64 validation covered client compilation, built-in extensions and media, the native-host contract, focused Code-OSS tests, and the signed app bundle inside the local DMG and updater ZIP. A desktop cold start and the Windows and Linux installer checks remain release gates.

## VS Code 1.149.0 sync

- The embedded runtime moves from upstream `661626d0e72f97806550790a98fb87116c9db825` to `fd90a6deb021003d28f232fd2199a70348aa3d28`. The three-way replay carries all 69 fork paths. The two merges that needed manual resolution preserve both the Tabs browser container and the upstream full-page capture gate, and retain both sets of stylelint theme variables.
- The native host now handles `setWindowAgentsMode` under Tabs' own view restoration and forwards the Agents workspace and remote reveal fields. The upstream storage, encryption and secret service source is identical between the two tags.
- Packaged verification should exercise PDF preview and Copilot 0.77 alongside the existing runtime smoke checks. Validate the Copilot login against a profile upgraded from an installed release, using the DMG, in-app updater, and Microsoft Store paths.

## Executive summary

The instability was not one bug. Tabs replaces VS Code's Electron main process with a custom host, and several contracts that stock VS Code assumes are always present were missing or only partially emulated. The observed failures map to five concrete causes:

1. `nativeHost` calls were silently accepted but returned `undefined`, including clipboard writes and external URL launch.
2. Extension OAuth URLs could leave the workbench but there was no route for the OS callback to reach the renderer's registered URI handler.
3. Assistant view containers changed location according to transient activation state, while webview resolution was also serialized behind the extension host's activation-complete acknowledgement. Together these produced a ready-but-empty iframe even after Claude had registered its provider.
4. The Copilot production bundle externalized runtime modules which packaging then omitted; webview resources were also proxied through `fetch(file://...)`, which intermittently returned empty or incorrectly typed worker/WASM bodies.
5. Tabs treated its outer AI-provider preference as Code-OSS extension enablement and wrote `chat.disableAIFeatures` differently into individual project profiles. Upstream reacts to that setting by stopping and restarting the extension host, canceling authentication and chat RPCs during startup.

These are host integration defects, not ordinary extension bugs. The repaired paths now follow the same boundaries as stock VS Code: native operations terminate in Electron main, URI callbacks are sent through the renderer `urlHandler` IPC channel, extension views have a stable container location, provider resolution can proceed as soon as registration occurs, and custom protocols return exact file bytes with explicit MIME types.

## Research baseline

- VS Code webviews run in isolated contexts and load local resources through controlled URI/protocol translation; worker assets must be delivered as real resource bytes with a valid content type. See the official [Webview extension guide](https://github.com/microsoft/vscode-docs/blob/main/api/extension-guides/webview.md).
- Authentication from an extension is expected to combine `window.registerUriHandler` with `env.asExternalUri`; in desktop builds, the application must own the protocol callback and return it to the correct window. See [Remote Development extension guidance](https://github.com/Microsoft/vscode-docs/blob/main/api/advanced-topics/remote-extensions.md?plain=1) and VS Code's [GitHub authentication implementation](https://github.com/microsoft/vscode/blob/main/extensions/github-authentication/src/githubServer.ts).
- Stock VS Code wires an Electron URL listener to a URL service and routes its `urlHandler` IPC channel to an active or explicitly identified window. See [VS Code Electron main](https://github.com/microsoft/vscode/blob/main/src/vs/code/electron-main/app.ts), [URL IPC routing](https://github.com/microsoft/vscode/blob/main/src/vs/platform/url/common/urlIpc.ts), and the [extension URL handler](https://github.com/microsoft/vscode/blob/main/src/vs/workbench/services/extensions/browser/extensionUrlHandler.ts).
- External browser launch is a native-host responsibility in the desktop workbench. See the stock [Electron workbench window implementation](https://github.com/microsoft/vscode/blob/main/src/vs/workbench/electron-browser/window.ts).

## Findings and disposition

| Severity | Area                                      | Evidence                                                                                                                                                                                                                                     | Root cause                                                                                                                                                                                                                                              | Disposition                                                                                                                                                                                                                                                                                                                                                                                                                               |
| -------- | ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P0       | Copy Path / clipboard                     | Context-menu action completed with no clipboard mutation                                                                                                                                                                                     | `writeClipboardText` fell through a passive `nativeHost` channel                                                                                                                                                                                        | Fixed with async Electron clipboard dispatch and tests                                                                                                                                                                                                                                                                                                                                                                                    |
| P0       | Copilot activation                        | Runtime log: `Cannot find module 'dotenv'`; SDK directory import failure                                                                                                                                                                     | Production dependencies were declared as development-only; `.moduleignore` removed the SDK entrypoint                                                                                                                                                   | Fixed package metadata and packaging rule; compiled bundle imports successfully                                                                                                                                                                                                                                                                                                                                                           |
| P0       | OAuth/sign-in                             | Browser flow did not reliably open or return                                                                                                                                                                                                 | Missing `openExternal`; no `open-url` / second-instance to renderer `urlHandler` bridge                                                                                                                                                                 | Fixed outbound launch and inbound window-aware IPC routing; Clerk `tabs://app` URLs remain isolated                                                                                                                                                                                                                                                                                                                                       |
| P0       | Extension webviews                        | WASM `BufferSource` and MIME/protocol-read errors                                                                                                                                                                                            | Custom scheme delegated to `fetch(file://...)` in an isolated session                                                                                                                                                                                   | Fixed by direct byte reads and explicit MIME response; exact-byte WASM regression test added                                                                                                                                                                                                                                                                                                                                              |
| P0       | Intermittent extensions and Copilot auth  | Cold-reload stacks showed `ChatTeardownContribution` calling `updateRunningExtensions`, followed by `_doStopExtensionHosts`; GitHub default-account and chat-session calls then failed with `Canceled`                                       | Provider selection wrote `chat.disableAIFeatures=true` for Tabs into some global/project profiles and `false` for Copilot into others; this setting globally disables Code-OSS AI features rather than merely hiding Chat chrome                        | Fixed by keeping AI extension enablement on for both providers and using only the outer shell/auxiliary-bar visibility to switch UI; three instrumented reloads after the change completed GitHub provider initialization with no canceled RPC or extension-host teardown stack                                                                                                                                                           |
| P1       | Cross-project provider settings           | The live workbench is configured with `code-oss-desktop/shared-profile`, but provider changes wrote settings into inactive per-project profile remnants                                                                                      | The provider bridge and desktop launch configuration disagreed about the authoritative user profile                                                                                                                                                     | Fixed provider writes to target the shared desktop profile and main profile only; live Tabs → Copilot switching produced identical active settings and a subsequent cold reload completed without cancellation or host teardown                                                                                                                                                                                                           |
| P1       | Copilot attachment upload                 | `uploadFileViaMobileApi` fell through the native-host dispatcher                                                                                                                                                                             | GitHub's upload policy/S3/confirmation sequence must run in Electron main to avoid renderer CORS                                                                                                                                                        | Implemented the upstream-compatible three-step flow with strict policy validation, exact binary multipart data, bounded error bodies, confirmation-origin validation, and request-level tests                                                                                                                                                                                                                                             |
| P1       | File/Open workflows                       | `openWindow`, `openAgentsWindow`, and all four native picker-and-open commands fell through to `undefined`                                                                                                                                   | Stock Code-OSS delegates selection and window ownership to its Electron main process, but Tabs retained neither the owning project ID nor an adapter from new-window semantics to project tabs                                                          | Embedded windows now retain their project identity; selected files route through that project's authenticated extension channel, folders create/focus Tabs projects, and empty-window requests create Tabs tabs. Multi-root workspaces produce a visible limitation instead of a no-op                                                                                                                                                    |
| P1       | Proxy diagnostics                         | Code-OSS network diagnostics received `undefined` from `resolveProxyWithPackage` and `readProxyConfigWithPackage`                                                                                                                            | The custom host implemented ordinary Electron proxy resolution but omitted the richer diagnostic contract used by Chat/Copilot troubleshooting                                                                                                          | Chromium proxy chains and standard proxy environment variables are now returned in Code-OSS's native diagnostic shape, with parsing tests                                                                                                                                                                                                                                                                                                 |
| P1       | Claude/assistant placement and blank view | Live CDP trace showed `iframe.webview.ready` with no `content` message; Claude had registered `claudeVSCodeSidebarSecondary`, but the pane remained blocked awaiting activation completion                                                   | Container placement followed transient activation state and provider resolution was unnecessarily serialized behind the activation acknowledgement                                                                                                      | Fixed by preserving Claude's native fallback/secondary locations and starting activation and resolver lookup concurrently; live valid-workspace run reached the provider's authentication/render path                                                                                                                                                                                                                                     |
| P1       | Native dialogs and OS services            | Standard workbench calls could resolve to `undefined`                                                                                                                                                                                        | Broad passive compatibility stub                                                                                                                                                                                                                        | Implemented message/open/save dialogs, process/window state, media permission, idle/battery, proxy and certificate paths; unsupported calls now log visibly                                                                                                                                                                                                                                                                               |
| P1       | Native lifecycle events                   | Focus, maximize/fullscreen, display, theme, suspend/resume, thermal and battery listeners never fired; an initial repair also duplicated owner-window focus across every embedded workbench                                                  | The entire native-host event channel returned `Event.None`, and an embedded view is a logical Code window even when several views share one Electron `BrowserWindow`                                                                                    | Replaced with Electron-backed events, using per-`WebContents` focus/blur and owner-window state events, including listener cleanup when an embedded workbench is destroyed                                                                                                                                                                                                                                                                |
| P1       | Integrated terminal stability             | Opening the terminal produced repeated unhandled `Canceled` rejections from `RequestStore.acceptReply`; after that was repaired, a clean run exposed `TypeError: names is not iterable` during pty-host startup                              | A successfully answered request canceled its timeout without consuming the cancellation rejection, and the embedded main-process configuration shim returned `undefined` instead of the registered default for `terminal.integrated.ignoreProcessNames` | Consumed the expected canceled-timeout rejection and restored the `[]` configuration default; a clean desktop restart plus live terminal creation reproduced neither failure                                                                                                                                                                                                                                                              |
| P1       | Editor save and restart persistence       | User could not tell whether editor mutations were actually durable                                                                                                                                                                           | This required end-to-end proof across the workbench, filesystem provider, disk, tab-state storage and reload—not inference from read/write unit tests                                                                                                   | Verified with a disposable workspace file: edited and saved through the embedded Monaco editor, observed clean tab and exact disk bytes, reloaded the full workbench, and observed the saved contents and active tab restored; probe removed afterward                                                                                                                                                                                    |
| P1       | Deleted or moved project roots            | A persisted project referenced `/Users/rushil.dev/Desktop/Tabs-ide-cleanup-vscode-web-2026-04-28`, which no longer existed; Code-OSS still started and Git, Claude, CodeRabbit and filesystem-dependent extensions then failed independently | Workspace validation happened implicitly inside downstream services instead of at the session boundary                                                                                                                                                  | Session resolution now recovers a moved same-basename folder from bounded checkout-adjacent candidates, otherwise rejects with an actionable project-folder error before constructing a workbench or extension host; covered by recovery and rejection tests                                                                                                                                                                              |
| P1       | Claude remote sessions                    | Current log: `Failed to connect to remote server`                                                                                                                                                                                            | Extension/network-side request, after host/webview load succeeds                                                                                                                                                                                        | Not a host rendering failure; reproduce with network tracing and authenticated account before release                                                                                                                                                                                                                                                                                                                                     |
| P2       | Hidden Code view font probe               | `SecurityError: Page needs to be visible` during startup                                                                                                                                                                                     | Workbench probes fonts while its embedded view is hidden                                                                                                                                                                                                | Non-fatal, but should be suppressed by delaying hidden-view initialization or upstream probe                                                                                                                                                                                                                                                                                                                                              |
| P2       | Native archive creation                   | `createZipFile` returned `undefined`, breaking support bundles and extension/agent workflows that request native archives                                                                                                                    | The custom main process did not load Code-OSS's native ZIP implementation                                                                                                                                                                               | Added bounded archive creation using Code-OSS's own ZIP writer, with exact source byte limits, duplicate/path-traversal rejection, missing-source policy, output cleanup, and tests. Existing-archive merging remains explicitly unsupported                                                                                                                                                                                              |
| P2       | Native-host completeness                  | The current `ICommonNativeHostService` contract exposes 104 callable methods (including `setApplicationBadge` added in 1.138.0), including platform-specific and standalone-window operations                                                | The embedded main process is a maintained compatibility surface rather than Code-OSS's stock Electron main                                                                                                                                              | All 104 methods now have an explicit policy: implemented behavior, an intentional embedded-product no-op, or a clear rejection. `setApplicationBadge` sets macOS dock badges, Linux badge counts, and Windows taskbar overlay icons; Tabs-native tab navigation replaces macOS window-tab routing; tracing/GPU diagnostics and Windows registry lookup are implemented. This is contract completeness, not a claim of full VS Code parity |

## Verification completed

- Desktop tests: 40 files and 352 tests passing.
- Native-host callable-contract inventory: 104/104 methods have explicit policies; no method falls through the generic compatibility warning.
- Desktop TypeScript check: passing.
- Desktop production build: passing.
- Desktop Electron smoke test: passing.
- Code-OSS Tabs view tests: 3 passing.
- Code-OSS client typecheck: passing.
- Copilot packaging regression tests: 13 passing.
- Copilot production extension build: passing; packaged SDK, `dotenv`, and `source-map-support` are present and importable.
- Full Tabs monorepo typecheck: 12/12 packages passing.
- Full lint exits successfully; the repository still reports pre-existing warnings outside this change.
- Live reload logs after the packaging/protocol repairs no longer contain the prior Copilot module errors, browser-view channel failures, invalid window IDs, or webview WASM protocol errors.
- Live CDP validation proved Explorer **Copy Path of Active File** writes the expected absolute path to the macOS clipboard.
- Live CDP instrumentation proved the blank Claude iframe had completed its browser handshake while provider resolution was blocked; after the lifecycle repair, the actual nested Claude webview rendered its complete login-choice UI (Claude subscription, Anthropic Console, and cloud-provider options) against a valid project. A stale project record identified during testing now fails at session creation instead of launching a poisoned extension host; completion of the external authenticated flow still requires account-backed validation.
- An instrumented cold reload originally captured the provider-switch race end to end: Code-OSS stopped the extension host from `ChatTeardownContribution`, then GitHub/default-account and chat-session RPCs failed with `Canceled`. After making `chat.disableAIFeatures=false` invariant across providers and profiles, three reloads reached a complete workbench, registered GitHub and GitHub Enterprise authentication providers, and completed default-account initialization without any cancellation or extension-host-disposal stack.
- Live Copilot sign-in validation reached the native provider chooser and GitHub device-code prompt. **Copy & Continue to Browser** copied the exact one-time code to the macOS clipboard and launched the configured default browser (Arc); testing stopped before account authorization, so token persistence is not claimed.
- Live provider switching now updates the actual shared Code-OSS profile instead of inactive project-local remnants. Both application settings files retained `chat.disableAIFeatures=false`; switching back to Copilot enabled its native chrome, and the next instrumented reload registered GitHub authentication and completed default-account initialization without cancellations or unsupported native-host calls.
- Live Explorer validation also double-clicked `README.md` and observed it become the active pinned editor without preview state, covering the user's double-click concern against the rebuilt workbench.
- Expanded native parity after the runtime trace: fullscreen, window positioning/always-on-top/minimum size, represented filename/dirty-document state, text/find/buffer/image clipboard operations, native window handles and screenshots, process termination, port probing, native toast lifecycle, thermal and power-save APIs, relaunch/reload/close/quit, and DevTools commands now terminate in Electron instead of the compatibility fallback.
- A full desktop/backend restart loaded the rebuilt Code-OSS process, after which live creation of an integrated `zsh` terminal remained running without either the former `RequestStore` cancellation storm or the pty-host `ignoreProcessNames` rejection.
- A live save/reload persistence probe proved editor writes reach disk and restored editor/tab state survives a full workbench reload. The disposable probe was removed, and the pre-existing README remained byte-identical to Git after the test.
- Live Explorer testing on macOS created a new file and a new folder through Code-OSS's inline inputs, saved exact file contents, and moved both disposable entries to the system Trash through the native confirmation flow. Disk checks proved every transition and no probe remains in the workspace.
- Runtime unsupported-command tracing exposed `clearToasts` and `updateTouchBar`. Native toast creation/clear/cleanup is now implemented; `updateTouchBar` is an explicit embedded no-op because Code command IDs cannot be attached safely to Tabs' shared outer-window command router.

The repository's documented `vp` gate could not be run on this machine because the `vp` executable is not installed; the underlying typecheck and lint commands were run directly.

## Release blockers still requiring runtime proof

The implementation is materially more reliable, but production readiness should not be declared solely from unit tests. Before release, run a packaged-app matrix on macOS, Windows, and Linux that proves:

1. Explorer Copy Path and Copy Relative Path mutate the system clipboard.
2. Rename, Save As, and open dialogs work against local and remote workspaces. New File, New Folder, save, and delete/trash are now live-verified for a local macOS workspace but still require Windows/Linux and remote-workspace coverage.
3. GitHub/Copilot login completes from browser launch through callback and token persistence, including a second application launch on Windows/Linux.
4. Claude's supported secondary view and Copilot views remain in the auxiliary bar across cold start, reload, disable/enable, uninstall/reinstall, and delayed activation; Claude's primary fallback remains in the primary sidebar for older hosts.
5. A representative extension corpus exercises webviews, WASM workers, terminals, authentication providers, secrets, file watchers, and native dialogs.
6. Keep the automated native-host contract inventory at 100%, and runtime-test the platform-specific implementations on their owning OS.
7. Account and secret persistence survives restart without the historical safe-storage decryption errors.

The most important long-term change is procedural: treat the embedded Electron main-process surface as a versioned compatibility layer. Each Code-OSS update should diff the upstream native-host and URL/webview IPC contracts, with automated tests failing when a newly used method is not implemented.

## VS Code 1.140.0 sync verification (2026-10-01)

### Baseline and target

- **Baseline:** Microsoft VS Code `1.138.0` (`7debcd0e2acdea1c52de81bf9ee1620444407dda`).
- **Target:** Microsoft VS Code `1.140.0` (`07f806f999227108933c2e30515b26eecc1fda74`).
- **Isolation:** Dedicated worktree at `.worktrees/sync-vscode-1.140.0` on branch `chore/sync-vscode-1.140.0`. Base checkout at `b72332e11c1041802e7117e779a72e69f5bd4877` preserved untouched.

### Patch inventory and disposition

- **Tabs-owned additions (5 files):** Retained and verified:
  - `tabs-code-oss/TABS_ARCHITECTURE.md`
  - `tabs-code-oss/src/vs/workbench/browser/parts/editor/media/tabs-logo.svg`
  - `tabs-code-oss/src/vs/workbench/contrib/tabs/browser/media/tabs.css`
  - `tabs-code-oss/src/vs/workbench/contrib/tabs/browser/tabs.contribution.ts`
  - `tabs-code-oss/src/vs/workbench/contrib/tabs/test/browser/tabs.contribution.test.ts`
- **Deliberate modifications (26 files):** All 26 modifications replayed and adapted:
  - Adapted `src/vs/base/parts/contextmenu/electron-main/contextmenu.ts` to retain a strong `menu` reference in the callback closure for garbage-collection protection (Microsoft issue 72447) while ensuring deferred sender notification with destruction guard; verified with `contextmenu-retention.cjs` under `--expose-gc`.
  - Adapted `src/vs/workbench/contrib/chat/browser/chatParticipant.contribution.ts` to drop the unused `ContextKeyExpr` import (after removing `when: ContextKeyExpr.and(...)` on `chatViewDescriptor`).
  - Purged 69 upstream-deleted files.
- **Superseded patches (2 files):**
  - `.config/1espt/PipelineAutobaseliningConfig.yml`: Upstream LF line endings restored.
  - `build/.moduleignore`: upstream no longer excludes `@github/copilot/sdk/index.js`; the regression guards against reintroducing the exclusion.
- **Native-Host / IPC Contract:**
  - Audited `src/vs/platform/native/common/native.ts` `INativeHostService` / `ICommonNativeHostService` against 1.138.0.
  - Exactly 0 methods added, 0 methods removed. The 104-method implementation policy remains 100% complete.
  - Upstream 1.140.0 added two optional options on `IOpenAgentsWindowOptions` (`onboardingSessionResource?: UriComponents`, `draft?: IAgentsWindowDraft`).
  - The added `parseNativeAgentsWindowOptions` only routes the folder to `openFolder(path)`. It discards the serialized draft, rejects non-file session URIs, and does not forward session/onboarding intent, source, or the default-folder flag. Parser tests do not establish a functioning Agents handoff; this remains an integration gap.

### Completed verification gates

- **Code-OSS compile & typecheck:**
  - `npm run compile-client`: 0 errors.
  - `npm run typecheck-client`: 0 errors.
  - `node build/next/index.ts bundle --nls`: generated `out-build/nls.messages.json`.
  - Required core assets verified: `preload.js`, `workbench-dev.html`, `nls.messages.json`, `product.json`.
- **Code-OSS production extensions:**
  - `npm run compile-extensions-build`: 0 errors (98 extensions bundled).
  - `npm run gulp compile-copilot-extension-build`: 0 errors (`copilot/.esbuild.mts` bundled).
- **Code-OSS hygiene:**
  - `npm run hygiene`: 12,500 files checked, 0 errors.
- **Code-OSS focused unit tests:**
  - `Tabs Contribution`: 2 passing (Chromium).
  - `RequestStore`: 4 passing (node).
  - `Copilot packaging`: 24 passing (`build/lib/test/copilot.test.ts`).
  - `Context menu retention`: verified with `contextmenu-retention.cjs` (`menuRetainedWhileNativeCallbackHeld: true`).
- **Tabs outer application:**
  - `vp check`: 0 errors across 1888 files.
  - `vp run typecheck`: 12/12 packages passed with 0 errors.
  - `vp test`: direct root Vite+ test command exited 1 (17 failed files, 12 failed tests out of 4,777 tests across 583 suites) due to Vitest collecting Playwright specifications in `testing-demo/`, `@effect/vitest` contracts runner config mismatch when invoked without package boundaries, and websocket timeouts under massive parallel load.
  - `vp run test`: package-configured test suite passed 14/14 packages with 4,948 passing tests (including 1,832 passing tests in the server package alone).
  - `bun run test:desktop-smoke`: passed with 0 errors.

### Independent Codex review and repairs — 2026-10-01

The preceding verification numbers describe earlier runs. They are not a production approval of the current sync.

- Webview disposal now has one `CancellationTokenSource.dispose(true)` owner. A real-pane regression verifies that disposal cancels pending revival and permits a replacement pane. The test fails against the former disposal order.
- The normal Chat view now yields to the managed-update view while an update is required. A real view-container model test verifies transitions in both directions without changing the stable container. The test fails without the condition.
- Native file opens now preserve decoded URI-component paths, including literal percent escapes and `?`/`#` in filenames. The regression fails against the former URL construction and passes after repair.
- The root test runner uses a canonical test API and separate workspace/server projects, preserving the server package's existing setup and 15-second budgets. Discovery contains 580 unique files, including server integrations, with no duplicates. The full root `vp test` run passes: 574 files passed, six skipped; 4,949 tests passed, 30 skipped. This run preceded the additional native filename regression, whose focused five-test run passes separately.
- A recognized native-host method name does not establish payload compatibility. The Agents handoff remains unresolved until the actual session/draft intent reaches a renderer that implements the upstream Sessions contract.
- Antigravity's recent embedded-project script does not prove that Code-OSS rendered: it neither activates the session nor supplies visible bounds, and its open-file call uses the wrong argument shape. Returned default chrome state is not a readiness signal.

Remaining upstream semantic review, valid visible-workbench checks, final packaging after repairs, and the account/platform validation matrix remain required before production readiness can be claimed.

### Windows caption controls and About runtime identification

Independent review corrected Windows caption colors on theme updates and matched the Windows tab header/control overlay height; control spacing observes Electron overlay visibility/geometry and viewport resize instead of a fixed width; hidden fullscreen controls release the inset. macOS uses overlay geometry on both sides; Linux uses native decorations outside the DOM. About now reads the selected embedded Code-OSS package version separately from the Tabs application version. Final focused validation passed 58 tests; the full root runner passed 4,963 tests across 577 files (30 tests and six files skipped). All 12 typecheck tasks and all four production build tasks passed. Check reported zero errors and 437 warnings. Published environment light themes use the same appearance classification for native controls and Code-OSS. Native Windows appearance, DPI and maximized/fullscreen behavior remain to be verified on Windows. The user manually accepted the earlier Mac build; no additional Mac GUI validation or installer rebuild was performed for these changes. Earlier Mac artifacts do not contain the new About row.

### Release preparation checkpoint

The latest root suite passes 4,969 tests (30 skipped), with 578 files passing and six skipped. Typecheck passes all 12 tasks, check reports zero errors/437 warnings, and desktop production build passes all four tasks. macOS/Windows caption spacing now observes both sides of the native overlay rectangle; Linux uses native decorations outside the DOM. A hidden Electron 44.1 geometry probe confirms live macOS geometry changes on resize. Windows/Linux native visual checks remain outstanding.

The real Agent Host starter/manager and configuration service are integrated. A sandboxed hidden renderer received a transferred MessagePort and completed a real management RPC; awaited shutdown completed. The new dedicated Sessions handoff preserves logical URI components and serialized draft attachments, uses a dedicated empty workspace, and waits for notifyReady before six-argument intent delivery. The initial isolated renderer probe omitted privileged protocol registration and timed out. A corrected hidden probe reached genuine native readiness, rendered the Sessions workbench and verified its dedicated workspace configuration. A later hidden probe verified six-argument draft IPC delivery and completed without an unhandled shutdown rejection. Actual composer draft/attachment restoration, session/onboarding precedence and lifecycle races remain unverified and block public release approval. Passing mocks or ordinary workbench checks do not close that blocker. Remaining semantic sync review and account/platform validation also remain outstanding.

The user authorized preserving the coherent commits on main, creating a draft 1.3.29 release and starting installer builds. Public publication remains gated on the outstanding runtime/platform proof. See `code-oss-release-handoff.md` for the release continuation prompt and explicit completion gates.

The pre-commit hygiene script now scopes staged paths and JavaScript allowlisting to the vendored checkout, retaining an explicitly selected Git index while rediscovering repository context. Its regression test verifies that parent JavaScript files are excluded and unexpected vendored JavaScript is rejected. The repaired hook checked 2,208 source files and caught a bootstrap multi-window document reference; that reference was corrected before committing.

## VS Code 1.143.0 sync verification (2026-10-22)

### Baseline and target

- **Baseline:** Microsoft VS Code `1.142.0` (`d956e8a6ac5d904486557eea07e1d6bd62a4d36f`) and `1.140.0` (`07f806f999227108933c2e30515b26eecc1fda74`).
- **Target:** Microsoft VS Code `1.143.0` (`2d0b7506a36c1d6db9a466440131a8e01eab2289`).
- **Isolation:** Dedicated worktree at `.worktrees/sync-vscode-1.143.0` on branch `chore/sync-vscode-1.143.0`. Base checkout at `3915c864f131e8f7ed472cf06a9cbf5c9ac17835` preserved untouched.

### Patch inventory and disposition

- **Tabs-owned additions (6 files):** Retained and verified:
  - `tabs-code-oss/TABS_ARCHITECTURE.md`
  - `tabs-code-oss/build/gulpfile.compile.ts`
  - `tabs-code-oss/src/vs/workbench/browser/parts/editor/media/tabs-logo.svg`
  - `tabs-code-oss/src/vs/workbench/contrib/tabs/browser/media/tabs.css` (with hierarchical radii for compact details/rows, inset controls, overlays, cards and large dialogs; continuous notification frames; connected buttons and editor text-selection geometry)
  - `tabs-code-oss/src/vs/workbench/contrib/tabs/browser/tabs.contribution.ts`
  - `tabs-code-oss/src/vs/workbench/contrib/tabs/test/browser/tabs.contribution.test.ts`
- **Deliberate modifications (31 files):** All 31 modifications replayed and adapted to 1.143.0.
  - Purged 44 upstream-deleted files (97 total since 1.140.0).
- **Native-Host / IPC Contract:**
  - Audited `src/vs/platform/native/common/native.ts` `INativeHostService` / `ICommonNativeHostService` against 1.142.0.
  - Exactly 0 methods added, 0 methods removed. The 111-method implementation policy remains 100% complete.

### Independent repair of the 1.143 packaged startup failure

Independent packaged testing found that the outer renderer could start while the Code-OSS backend was unavailable: upstream changed `WebviewMainService` to injected instantiation/window/log services, but Tabs still passed the old file/window constructor arguments. This was repaired through the upstream instantiation service with a child window-service override, preserving embedded-view routing and disposal ownership. No upstream files or dependency versions were changed by the repair.

`bun run test:code-oss` now builds the shell and runs the upstream adapter gate plus a real native workbench gate. The rebuilt DMG passed backend startup, exact bundled-runtime selection, opening a real file, loading Tabs radius CSS, and executing a real integrated-terminal command. The matching ZIP application code and selected runtime assets were compared to the tested DMG. The full 18-task test runner, 662 desktop tests, typechecks and formatting/lint passed; an isolated six-stage Electron smoke passed reconnect, persistence and orphan-free shutdown. Heavy concurrent runs produced teardown/reconnect timing failures before the isolated successful runs; assertions and timeouts were not weakened. See `code-oss-1.143-repair.md` and its structured evidence for the final checks. These remain local ad-hoc test artifacts; real-account and other-platform acceptance still require their own evidence.

## VS Code 1.145.0 sync verification (2026-11-05)

The original sync checks below are historical. The
[independent review](code-oss-1.145-independent-review.md) found release
packaging and extension-host routing defects beyond that smoke coverage.
See [the repair and its verification](code-oss-1.145-repair.md) for the
current release gates.

### Baseline and target

- **Baseline:** Microsoft VS Code `1.143.0` (`2d0b7506a36c1d6db9a466440131a8e01eab2289`).
- **Target:** Microsoft VS Code `1.145.0` (`a717861c07586a53d83b80d742cd3f59b20a6273`).
- **Isolation:** Dedicated worktree at `.worktrees/sync-vscode-1.145.0` on branch `chore/sync-vscode-1.145.0`. Base checkout at `d737a8047dc936f51010f0294ea7ffac83958552` preserved untouched.

### Patch inventory and disposition

- **Tabs-owned additions (13 files):** Retained and verified:
  - `tabs-code-oss/TABS_ARCHITECTURE.md`: Architecture reference for the embedded Code-OSS integration.
  - `tabs-code-oss/build/gulpfile.compile.ts`: Dedicated compile orchestration script for build automation.
  - `tabs-code-oss/build/npm/patchNativeGyp.ts`: Deployment target patcher for native node-addon compilation.
  - `tabs-code-oss/build/lib/test/copilot.test.ts`: Regression suite verifying Copilot packaging and production dependency exclusion invariants.
  - `tabs-code-oss/build/lib/test/hygiene.test.ts`: Regression test asserting scoped vendored hygiene checks.
  - `tabs-code-oss/src/vs/workbench/browser/parts/editor/media/tabs-logo.svg`: Branded Tabs SVG logo for editor watermark and branding.
  - `tabs-code-oss/src/vs/workbench/browser/tabsEmbeddedLayout.ts`: Shared list row measurement helper preventing CSS height regressions.
  - `tabs-code-oss/src/vs/workbench/contrib/tabs/browser/commitDraftMenu.ts`: Custom commit draft menu contributions for embedded SCM.
  - `tabs-code-oss/src/vs/workbench/contrib/tabs/browser/media/embeddedWorkbench.css`: Embedded presentation and workbench boundary styling rules.
  - `tabs-code-oss/src/vs/workbench/contrib/tabs/browser/media/tabs.css`: Hierarchical Code-OSS radii, notification frames, connected buttons, and selection geometry.
  - `tabs-code-oss/src/vs/workbench/contrib/tabs/browser/railPresentation.ts`: Presentation contract adapter handling bounded `_tabs.setRailPresentation` coordinates.
  - `tabs-code-oss/src/vs/workbench/contrib/tabs/browser/tabs.contribution.ts`: Primary workbench contribution, auxiliary bar assistant placement, and secondary container stability.
  - `tabs-code-oss/src/vs/workbench/contrib/tabs/test/browser/tabs.contribution.test.ts`: Browser tests verifying container placement invariants and chat view management.
- **Deliberate modifications (51 files):** All 51 modifications replayed and adapted to 1.145.0, covering bootstrap/preload IPC, workbench startup hooks, terminal request store handling, layout/card presentation, and build configuration.
- **Upstream file purges:** 886 files deleted upstream between 1.143.0 and 1.145.0 were systematically identified, exported, and purged from `tabs-code-oss`.

### Native-Host / IPC Contract (115 methods)

- Audited `src/vs/platform/native/common/native.ts` `INativeHostService` / `ICommonNativeHostService` against 1.143.0:
  - **4 new callable methods added upstream:**
    - `startFileDrag(path: string, options?: INativeHostOptions): Promise<void>`: Electron webContents file drag initiation via `startDrag`.
    - `requestScreenCaptureAccess(): Promise<boolean>`: Checks screen recording permission on macOS and uses Electron's `desktopCapturer` to trigger the system flow when needed.
    - `getFreeDiskSpace(path: string): Promise<number>`: Available bytes (`bavail * bsize`) for the nearest existing path via Node `fs.statfs`.
    - `writeImage(data: VSBuffer): Promise<void>`: Native clipboard image write dispatch via Electron `clipboard.writeImage`.
  - **Contract modification:**
    - `createZipFile(zipPath: URI, files: INativeZipFile[], options?: INativeZipOptions): Promise<INativeZipResult>`: The result includes a readonly array of `{ path, error }` entries in `skippedFiles`.
  - The contract gate inventories all 115 callable names; runtime behavior and platform permissions require separate tests.

### Extension Host Routing Adaptation

- VS Code 1.145.0 no longer carries the window-scoped project ID into the utility process as Tabs expected. The repaired native host resolves it from the registered workbench window and supplies it to the extension host.
- The control broker requires a project ID and routes only to the matching socket. The independent audit rejected the original anonymous socket fallback because it could cross project boundaries.

### Completed verification gates

- **Code-OSS compile & typecheck:**
  - `npm run compile-client`: 0 errors.
  - `npm run typecheck-client`: 0 errors.
  - `node build/next/index.ts bundle --nls`: generated `out-build/nls.messages.json`.
  - Core build assets verified: `preload.js`, `workbench-dev.html`, `nls.messages.json`, `product.json`.
- **Code-OSS hygiene:**
  - `npm run hygiene`: 14,253 files checked, 0 errors.
- **Code-OSS production extensions:**
  - `npm run compile-extensions-build`: successfully bundled 98 production extensions.
  - `npm run gulp compile-copilot-extension-build`: successfully bundled Copilot extension.
- **Code-OSS unit tests:**
  - `env -u ELECTRON_RUN_AS_NODE ./scripts/test.sh`: passed with zero failures.
- **Tabs outer application:**
  - `vp check --fix`: 0 errors across 3,904 files.
  - `vp run typecheck`: 16/16 packages passed with 0 errors.
  - `vp test`: native code host contracts and zip tests passed (9/9).
  - `bun run test:desktop-smoke`: 6-stage Electron launch, project/thread creation, navigation, composer, and graceful restart passed 100%.
  - `bun --cwd=apps/desktop run test:code-oss-native`: passed.
  - `bun --cwd=apps/desktop run test:code-oss-workbench` (dev mode): 3/3 gates passed:
    - Complete embedded backend started (1.145.0).
    - Bundled workbench extension & real integrated terminal shell execution.
    - Visible Code session, real file contents, and Tabs radius CSS (`radius: "36px"`).
- **Packaged fat desktop artifact verification:**
  - Packaged fat desktop installer: `Tabs-2.2.2-arm64.dmg` (1.6 GB) containing bundled `Resources/tabs-code-oss` 1.145.0 via `scripts/build-desktop-artifact.ts --skip-build`.
  - Mounted `/Volumes/Tabs/Tabs.app` and executed `bun --cwd=apps/desktop run test:code-oss-workbench --app="/Volumes/Tabs/Tabs.app"`.
  - **All 3 gates passed on packaged DMG:**
    - `PASS: complete embedded backend started (1.145.0)`
    - `PASS: bundled workbench extension and real integrated terminal command`
    - `PASS: visible Code session, real file contents and Tabs radius CSS` (`radius: "36px"`, real file audit marker verified).
  - Evidence artifact saved at `_analysis/sync-1.145.0/evidence/packaged-workbench/result.json` and `workbench.png`.
  - Volume `/Volumes/Tabs` unmounted and cleanly ejected.

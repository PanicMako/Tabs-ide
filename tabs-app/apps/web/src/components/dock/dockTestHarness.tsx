/**
 * Shared, realistic Dock fixture for browser tests and design screenshots: a dev server that is
 * fine, an API that crashed with a stack trace, failing tests, type errors and an idle database.
 * Test-only; nothing in the app imports it.
 */
import { vi, type Mock } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import type {
  ResourceTelemetryProcess,
  ResourceTelemetrySnapshot,
  TerminalAttachStreamEvent,
} from "@tabs/contracts";
import * as DateTime from "effect/DateTime";
import { DockWorkspace, type DockPreset, type DockWorkspaceProps } from "./DockWorkspace";
import type { DockTelemetryApi } from "./useDockResources";
import { useDockState } from "./dockState";
import { useDockPaneLayouts } from "./dockLayoutStore";
import { useDockActivity } from "./dockActivity";
import { previewTheme, restoreThemeSnapshot, snapshotThemeState } from "../../hooks/useTheme";

export const DOCK_FIXTURE_PRESETS: DockPreset[] = [
  {
    id: "web",
    label: "Web app",
    commands: ["bun run dev"],
    cwd: "/Users/sam/acme/apps/web",
    autoStart: true,
    env: {},
    previewUrl: "http://localhost:5173",
  },
  {
    id: "api",
    label: "API server",
    commands: ["bun run --watch src/server.ts"],
    cwd: "/Users/sam/acme/apps/api",
    autoStart: true,
    env: { PORT: "4000" },
  },
  {
    id: "tests",
    label: "Unit tests",
    commands: ["bun run test --reporter=verbose"],
    cwd: "/Users/sam/acme",
    autoStart: false,
    env: {},
  },
  {
    id: "types",
    label: "Typecheck",
    commands: ["bunx tsc --noEmit --pretty false"],
    cwd: "/Users/sam/acme",
    autoStart: false,
    env: {},
  },
  {
    id: "db",
    label: "Database studio with a deliberately long preset name",
    commands: [
      "bunx drizzle-kit studio --port 4983 --host 127.0.0.1 --verbose --config ./drizzle.config.ts",
    ],
    cwd: "/Users/sam/acme/packages/database",
    autoStart: false,
    env: {},
  },
];

export const DOCK_FIXTURE_OUTPUT: Record<
  string,
  { text: string; pid: number | null; exitCode: number | null }
> = {
  web: {
    pid: 121,
    exitCode: null,
    text: [
      "$ vite",
      "",
      "  VITE v6.2.0  ready in 412 ms",
      "",
      "  ➜  Local:   http://localhost:5173/",
      "  ➜  Network: use --host to expose",
      "  ➜  press h + enter to show help",
      "12:04:31 PM [vite] hmr update /src/routes/settings.tsx",
      "12:06:02 PM [vite] hmr update /src/components/Header.tsx, /src/index.css",
      "12:09:47 PM [vite] warning: Dynamic import of ./pages/Billing.tsx will not move module into another chunk",
    ].join("\n"),
  },
  api: {
    pid: 122,
    exitCode: null,
    text: [
      "$ bun run --watch src/server.ts",
      "[api] connected to postgres://localhost:5432/acme",
      "[api] listening on http://localhost:4000",
      "GET /health 200 2ms",
      "GET /users/42 200 18ms",
      "TypeError: Cannot read properties of undefined (reading 'email')",
      "    at serializeUser (/Users/sam/acme/apps/api/src/routes/users.ts:57:31)",
      "    at handler (/Users/sam/acme/apps/api/src/routes/users.ts:22:12)",
      "    at processTicksAndRejections (node:internal/process/task_queues:95:5)",
      "GET /users/77 500 9ms",
      "TypeError: Cannot read properties of undefined (reading 'email')",
      "    at serializeUser (/Users/sam/acme/apps/api/src/routes/users.ts:57:31)",
      "    at handler (/Users/sam/acme/apps/api/src/routes/users.ts:22:12)",
      "GET /users/81 500 7ms",
      "Error: connect ECONNREFUSED 127.0.0.1:6379",
      "    at TCPConnectWrap.afterConnect [as oncomplete] (node:net:1611:16)",
      "[api] redis unavailable, sessions fall back to memory",
    ].join("\n"),
  },
  tests: {
    pid: 123,
    exitCode: 1,
    text: [
      "$ vitest run --reporter=verbose",
      " ✓ src/lib/money.test.ts > formats cents (2 ms)",
      " ✓ src/lib/money.test.ts > rounds half up (1 ms)",
      " × src/lib/cart.test.ts > applies the discount once (4 ms)",
      " ✓ src/lib/dates.test.ts > parses ISO dates (1 ms)",
      "",
      " FAIL  src/lib/cart.test.ts > applies the discount once",
      "AssertionError: expected 1800 to be 2000 // Object.is equality",
      " ❯ src/lib/cart.test.ts:41:27",
      "     39|     const cart = createCart([{ sku: 'tee', price: 2000 }]);",
      "     40|     applyDiscount(cart, 'WELCOME10');",
      "     41|     expect(cart.total).toBe(2000);",
      "       |                           ^",
      "",
      " Test Files  1 failed | 2 passed (3)",
      "      Tests  1 failed | 3 passed (4)",
      "   Duration  612ms",
    ].join("\n"),
  },
  types: {
    pid: 124,
    exitCode: 2,
    text: [
      "$ tsc --noEmit --pretty false",
      "src/routes/settings.tsx(88,15): error TS2322: Type 'string | undefined' is not assignable to type 'string'.",
      "src/lib/cart.ts(14,3): error TS2554: Expected 2 arguments, but got 1.",
      "src/components/Header.tsx(9,10): error TS6133: 'useMemo' is declared but its value is never read.",
      "Found 3 errors in 3 files.",
    ].join("\n"),
  },
};

type DockCall = Mock<(...args: any[]) => any>;

export const dockCalls: Record<
  | "terminal"
  | "run"
  | "restart"
  | "stop"
  | "activate"
  | "save"
  | "add"
  | "manage"
  | "delete"
  | "preview"
  | "inspect"
  | "closeAll"
  | "agent"
  | "runCommand"
  | "createPreset",
  DockCall
> = {
  terminal: vi.fn(),
  run: vi.fn(),
  restart: vi.fn(),
  stop: vi.fn(),
  activate: vi.fn(),
  save: vi.fn(),
  add: vi.fn(),
  manage: vi.fn(),
  delete: vi.fn(),
  preview: vi.fn(),
  inspect: vi.fn(),
  closeAll: vi.fn(),
  agent: vi.fn(async (_text: string) => {}) as DockCall,
  runCommand: vi.fn(),
  createPreset: vi.fn(),
};

const listeners: Record<string, (event: TerminalAttachStreamEvent) => void> = {};

/** Push more output into a fixture terminal, as if the process printed it. */
export function emitDockOutput(terminalId: string, data: string) {
  listeners[terminalId]?.({
    type: "output",
    threadId: "dock",
    terminalId,
    data,
  } as TerminalAttachStreamEvent);
}

function telemetry(): ResourceTelemetrySnapshot {
  const proc = (pid: number, cpuPercent: number, residentBytes: number) =>
    ({
      identity: { pid, startTimeMs: 1000 },
      ppid: 1,
      cpuPercent,
      residentBytes,
      runTimeMs: 1_820_000,
    }) as ResourceTelemetryProcess;
  return {
    readAt: DateTime.makeUnsafe(Date.now()),
    sampleIntervalMs: 1000,
    health: { native: { status: "healthy" } },
    processes: [
      proc(121, 34, 310_000_000),
      proc(122, 12, 182_000_000),
      proc(123, 0, 40_000_000),
      proc(124, 0, 60_000_000),
    ],
  } as unknown as ResourceTelemetrySnapshot;
}

export const dockFixtureApi = {
  terminal: {
    observe: vi.fn(
      (input: { terminalId: string }, callback: (event: TerminalAttachStreamEvent) => void) => {
        listeners[input.terminalId] = callback;
        const fixture = DOCK_FIXTURE_OUTPUT[input.terminalId] ?? {
          text: "sam@mac acme % ",
          pid: 200,
          exitCode: null,
        };
        callback({
          type: "snapshot",
          snapshot: {
            threadId: "dock",
            terminalId: input.terminalId,
            cwd: "/Users/sam/acme",
            worktreePath: null,
            status: "running",
            pid: fixture.pid,
            history: `${fixture.text}\n`,
            exitCode: fixture.exitCode,
            exitSignal: null,
            label: input.terminalId === "shell" ? "zsh" : input.terminalId,
            updatedAt: new Date().toISOString(),
          },
        } as TerminalAttachStreamEvent);
        return () => {
          delete listeners[input.terminalId];
        };
      },
    ),
  },
  server: {
    getHostResources: vi.fn(async () => ({
      sampledAt: Date.now(),
      cpuCount: 8,
      totalMemoryBytes: 16_000_000_000,
      availableMemoryBytes: 8_000_000_000,
      cpuUtilization: null,
    })),
    onResourceTelemetry: vi.fn((callback: (snapshot: ResourceTelemetrySnapshot) => void) => {
      callback(telemetry());
      return () => {};
    }),
  },
} as unknown as DockTelemetryApi;

/** A stand-in for xterm: the fixture output, styled like a terminal, so screenshots read true. */
export const renderDockFixtureTerminal = vi.fn((id: string) => (
  <div
    role="region"
    aria-label={`Live terminal ${id}`}
    data-fixture-terminal={id}
    style={{
      height: "100%",
      overflow: "auto",
      padding: "12px 14px",
      fontFamily: "var(--font-mono)",
      fontSize: 12,
      lineHeight: 1.6,
      whiteSpace: "pre",
      background: "var(--background)",
      color: "var(--foreground)",
    }}
  >
    {(DOCK_FIXTURE_OUTPUT[id]?.text ?? "sam@mac acme % ") + "\n"}
  </div>
));

export type DockFixtureState = "empty" | "busy" | "shell";

const MINUTE = 60_000;

/** A believable past: tests and typecheck passed earlier today, then broke; the API restarted. */
export function seedDockHistory(scope = "fixture", now = Date.now()) {
  const passingTests = [
    "$ vitest run --reporter=verbose",
    " ✓ src/lib/money.test.ts > formats cents (2 ms)",
    " ✓ src/lib/money.test.ts > rounds half up (1 ms)",
    " ✓ src/lib/cart.test.ts > applies the discount once (3 ms)",
    " ✓ src/lib/dates.test.ts > parses ISO dates (1 ms)",
    "",
    " Test Files  3 passed (3)",
    "      Tests  4 passed (4)",
    "   Duration  588ms",
  ].join("\n");
  const event = (
    minutesAgo: number,
    itemId: string,
    label: string,
    kind: "started" | "finished" | "failed" | "stopped",
    extra: Record<string, unknown> = {},
  ) => ({
    id: `${itemId}-${minutesAgo}-${kind}`,
    itemId,
    label,
    kind,
    at: now - minutesAgo * MINUTE,
    ...extra,
  });
  useDockActivity.setState({
    events: {
      [scope]: [
        event(190, "tests", "Unit tests", "started"),
        event(189, "tests", "Unit tests", "finished", {
          exitCode: 0,
          command: "bun run test --reporter=verbose",
          output: passingTests,
          durationMs: 41_000,
        }),
        event(150, "types", "Typecheck", "started"),
        event(149, "types", "Typecheck", "finished", {
          exitCode: 0,
          command: "bunx tsc --noEmit --pretty false",
          output: "$ tsc --noEmit --pretty false\n",
          durationMs: 9_000,
        }),
        event(95, "api", "API server", "started"),
        event(60, "api", "API server", "stopped", {
          command: "bun run --watch src/server.ts",
          output: "[api] listening on http://localhost:4000\nGET /health 200 2ms",
          durationMs: 35 * MINUTE,
        }),
        event(58, "api", "API server", "started"),
        event(40, "web", "Web app", "started"),
        event(12, "tests", "Unit tests", "started"),
        event(11, "tests", "Unit tests", "failed", {
          exitCode: 1,
          command: "bun run test --reporter=verbose",
          output: DOCK_FIXTURE_OUTPUT.tests!.text,
          durationMs: 38_000,
        }),
        event(6, "types", "Typecheck", "started"),
        event(6, "types", "Typecheck", "failed", {
          exitCode: 2,
          command: "bunx tsc --noEmit --pretty false",
          output: DOCK_FIXTURE_OUTPUT.types!.text,
          durationMs: 8_000,
        }),
      ],
    },
    lastVisit: { [scope]: now - 30 * MINUTE },
  });
}

export function resetDockFixture() {
  for (const call of Object.values(dockCalls)) call.mockClear();
  renderDockFixtureTerminal.mockClear();
  useDockState.setState({ views: {} });
  useDockPaneLayouts.setState({ layouts: {} });
  useDockActivity.setState({ events: {}, lastVisit: {} });
}

/**
 * busy: web + api running, tests + types failed, db ready.
 * empty: a new project. shell: one plain terminal.
 */
export function mountDockFixture(
  state: DockFixtureState = "busy",
  height = 900,
  options: {
    loadSuggestions?: DockWorkspaceProps["loadSuggestions"];
    terminalIds?: string[];
    runningIds?: string[];
    renderTerminal?: DockWorkspaceProps["renderTerminal"];
  } = {},
) {
  const busy = state === "busy";
  if (busy) seedDockHistory();
  return render(
    <div style={{ height }}>
      <DockWorkspace
        scope="fixture"
        projectName="acme"
        cwd="/Users/sam/acme"
        presets={busy ? DOCK_FIXTURE_PRESETS : []}
        terminalIds={
          options.terminalIds ??
          (busy ? ["web", "api", "tests", "types"] : state === "shell" ? ["shell"] : [])
        }
        runningIds={options.runningIds ?? (busy ? ["web", "api"] : [])}
        activeTerminalId={busy ? "api" : state === "shell" ? "shell" : null}
        threadId="dock"
        api={dockFixtureApi}
        renderTerminal={options.renderTerminal ?? renderDockFixtureTerminal}
        onRun={dockCalls.run}
        onRestart={dockCalls.restart}
        onStop={dockCalls.stop}
        onActivate={dockCalls.activate}
        onNewTerminal={dockCalls.terminal}
        onCloseAll={dockCalls.closeAll}
        onAdd={dockCalls.add}
        onManage={dockCalls.manage}
        onDelete={dockCalls.delete}
        onSave={dockCalls.save}
        onPreview={dockCalls.preview}
        onInspectPreview={dockCalls.inspect}
        canInspectPreview
        onAddToAgent={dockCalls.agent}
        onRunCommand={dockCalls.runCommand}
        onCreatePreset={dockCalls.createPreset}
        loadSuggestions={
          options.loadSuggestions ??
          (async () => [
            { name: "dev", command: "bun run dev", detail: "turbo run dev --parallel" },
            { name: "test", command: "bun run test", detail: "vitest run" },
            { name: "lint", command: "bun run lint", detail: "oxlint . && prettier --check ." },
            { name: "build", command: "bun run build", detail: "turbo run build" },
          ])
        }
      />
    </div>,
  );
}

/**
 * Elements that spill out of Dock or out of their own box without scrolling. Log and terminal
 * regions scroll on purpose; text that ends in an ellipsis is clipped on purpose.
 */
export function findDockOverflow(root: Element = document.body): string[] {
  const dock = root.querySelector(".dock-workspace");
  if (!dock) return ["no .dock-workspace"];
  const bounds = dock.getBoundingClientRect();
  const problems: string[] = [];
  for (const element of dock.querySelectorAll<HTMLElement>("*")) {
    if (element.closest('[role="log"], [data-fixture-terminal], [data-dock-scroll]')) continue;
    const style = getComputedStyle(element);
    if (style.display === "none" || style.visibility === "hidden") continue;
    const rect = element.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) continue;
    const name = `${element.tagName.toLowerCase()}.${[...element.classList].join(".")} "${(element.textContent ?? "").trim().slice(0, 40)}"`;
    const clippedByAncestor = (() => {
      for (
        let parent = element.parentElement;
        parent && parent !== dock;
        parent = parent.parentElement
      ) {
        const overflow = getComputedStyle(parent).overflowX;
        if (overflow !== "visible") return true;
      }
      return false;
    })();
    if (!clippedByAncestor && (rect.right > bounds.right + 1 || rect.left < bounds.left - 1))
      problems.push(`outside Dock horizontally: ${name}`);
    const clipsOnPurpose =
      style.textOverflow === "ellipsis" ||
      style.overflowX === "auto" ||
      style.overflowX === "scroll" ||
      style.overflow === "auto" ||
      style.overflow === "scroll";
    if (
      !clipsOnPurpose &&
      element.scrollWidth > element.clientWidth + 1 &&
      style.overflowX !== "visible"
    )
      problems.push(`clipped content: ${name}`);
    if (
      !clipsOnPurpose &&
      style.overflowX === "visible" &&
      element.children.length === 0 &&
      element.scrollWidth > element.clientWidth + 2 &&
      element.clientWidth > 0
    )
      problems.push(`text spills: ${name}`);
  }
  return [...new Set(problems)].slice(0, 30);
}

/**
 * Screenshots of Dock: dark and light, large and small. Files go to `dir`, named
 * `dock-<state>-<theme>-<width>.png`. Returns overflow findings per shot.
 */
export async function shootDock(
  dir: string,
  states: DockFixtureState[] = ["busy", "empty"],
  prepare?: (state: DockFixtureState) => Promise<void>,
) {
  const original = snapshotThemeState();
  const findings: Record<string, string[]> = {};
  try {
    for (const [width, height] of [
      [1440, 900],
      [960, 700],
    ] as const) {
      for (const theme of ["true-black", "tabs-light"] as const) {
        for (const state of states) {
          resetDockFixture();
          previewTheme(theme);
          await page.viewport(width, height);
          const screen = await mountDockFixture(state, height);
          await new Promise((resolve) => setTimeout(resolve, 700));
          if (prepare) await prepare(state);
          await new Promise((resolve) => setTimeout(resolve, 400));
          const name = `dock-${state}-${theme === "true-black" ? "dark" : "light"}-${width}`;
          findings[name] = findDockOverflow();
          await page.screenshot({ path: `${dir}/${name}.png` });
          await screen.unmount();
        }
      }
    }
  } finally {
    restoreThemeSnapshot(original);
    await page.viewport(1280, 900);
  }
  return findings;
}

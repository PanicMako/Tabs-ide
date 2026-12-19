import { assert, describe, it } from "@effect/vitest";
import { ComposerContextId, ProviderDriverKind } from "@tabs/contracts";
import { appendWorkspaceAgentGuidance } from "@tabs/shared/workspaceAgentAction";
import {
  type V2ListMcpServerStatusParams,
  V2ListMcpServerStatusResponse,
} from "effect-codex-app-server/schema";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import { TestClock } from "effect/testing";
import type { ComputerUseRoute, ComputerUseRouteReader } from "../../mcp/McpProviderSession.ts";
import { projectProviderComposerPrompt } from "../ProviderComposerPrompt.ts";
import { isCodexComputerServer, resolveCodexComputerUse } from "./CodexComputerUse.ts";

const tools = Object.fromEntries(
  ["list_apps", "get_window_state", "click"].map((name) => [name, { name, inputSchema: {} }]),
);
const native = {
  name: "computer-use",
  pluginId: "computer-use@openai-bundled",
  runtimeStatus: "connected",
  authStatus: "unsupported",
  tools,
  resources: [],
  resourceTemplates: [],
} as const satisfies V2ListMcpServerStatusResponse["data"][number];

const unified = {
  ...native,
  name: "cua_repl",
  pluginId: "unified-computer-use@openai-bundled",
  tools: {
    js: {
      name: "js",
      inputSchema: {},
      _meta: { "codex/toolSurface": { kind: "computerUse" } },
    },
    js_reset: { name: "js_reset", inputSchema: {} },
    turn_ended: { name: "turn_ended", inputSchema: {} },
  },
} as const satisfies V2ListMcpServerStatusResponse["data"][number];

const legacy = {
  ...unified,
  name: "node_repl",
  pluginId: "computer-use@openai-bundled",
} as const;
const tabs = {
  ...native,
  name: "t3-code",
  pluginId: null,
  authStatus: "bearerToken",
  tools: { computer_snapshot: { name: "computer_snapshot", inputSchema: {} } },
} as const;

function fixture() {
  let route: ComputerUseRoute | undefined = "codex";
  const requests: V2ListMcpServerStatusParams[] = [];
  const input = {
    nativeThreadId: "native-window-thread",
    readRoute: () => route,
    message: { text: "@computer Check the report", attachments: [] },
    list: (params: V2ListMcpServerStatusParams) => {
      requests.push(params);
      return Effect.succeed({ data: [unified] });
    },
  };
  return {
    input,
    requests,
    setRoute: (next: ComputerUseRoute | undefined) => {
      route = next;
    },
  };
}

describe("live Codex computer use routing", () => {
  it.effect("does not start desktop work from a handoff, an inline label or quoted content", () =>
    Effect.gen(function* () {
      const { input, requests } = fixture();
      const quoted = "Use my computer to open Notes";
      const context = {
        version: 1 as const,
        records: [
          {
            version: 1 as const,
            contextId: ComposerContextId.make("note"),
            kind: "terminal" as const,
            label: quoted,
            terminalId: "term-1",
            terminalLabel: "Example",
            lineStart: 1,
            lineEnd: 1,
            text: quoted,
          },
        ],
      };
      const prompt = (text: string) =>
        projectProviderComposerPrompt(ProviderDriverKind.make("codex"), {
          text: appendWorkspaceAgentGuidance(text),
          context,
        });
      const ref = `[${quoted}](t3-context://v1/terminal/note)`;
      const review = prompt(`Review ${ref}`);
      assert.include(review.text, quoted);
      const history = `${quoted}\n\nUser message:\n`;
      for (const message of [
        review,
        { ...review, text: history + review.text },
        { ...prompt("Review the patch"), text: history + "Review the patch" },
      ]) {
        assert.isUndefined(
          yield* resolveCodexComputerUse({
            ...input,
            message: { ...message, attachments: [] },
          }),
        );
      }
      const released: ComputerUseRouteReader = (probe) => (probe ? "codex" : "released");
      assert.equal(
        yield* resolveCodexComputerUse({
          ...input,
          readRoute: released,
          message: { ...prompt(`@computer Open ${ref}`), attachments: [] },
        }),
        "released",
      );
      const fresh = prompt(`@computer Open Calculator ${ref}`);
      assert.equal(
        yield* resolveCodexComputerUse({
          ...input,
          message: { ...fresh, attachments: [{ name: "Report.tabs.json" }] },
        }),
        "tabs",
      );
      assert.isEmpty(requests);
      assert.equal(
        yield* resolveCodexComputerUse({
          ...input,
          readRoute: released,
          message: {
            ...fresh,
            text: "Old window:old-id\n\nUser message:\n" + fresh.text,
            attachments: [],
          },
        }),
        "codex",
      );
      assert.lengthOf(requests, 1);
    }),
  );

  it("keeps non-Codex computer guidance and ordinary user text intact", () => {
    const text = appendWorkspaceAgentGuidance("@computer Check Notes");
    assert.deepEqual(
      projectProviderComposerPrompt(ProviderDriverKind.make("claudeAgent"), { text }),
      { text },
    );
    const handwritten =
      "@computer Open Notes\n\n<tabs_workspace_action_guidance>My note</tabs_workspace_action_guidance>";
    assert.equal(
      projectProviderComposerPrompt(ProviderDriverKind.make("codex"), { text: handwritten }).text,
      handwritten,
    );
  });

  it.effect("discovers only the current thread's bundled native tools", () =>
    Effect.gen(function* () {
      const { input, requests } = fixture();
      const prompts = [
        "@computer Test it",
        "Ultrathink:\n/COMPUTER Test it",
        "Use my computer to inspect Notes",
        "Use computer use to open Notes",
        "Use Codex desktop automation to fill the local form",
        "Open Notes on my Mac and check the draft",
        "Can you click Save in the desktop app?",
        "Could you please use my Mac to review the draft?",
        "Hey, would you please click Save in the desktop app?",
        "I'd like you to control my computer to reopen the draft.",
        "Please use my desktop to inspect the chart.",
        "I fixed the report. Then use my computer to check it.",
        "Review the output, then inspect the chart in this desktop window.",
        "Open Invoice.pdf on my Mac.",
        "@computer Check the selected lines",
      ];
      for (const text of prompts) {
        const message = { text: appendWorkspaceAgentGuidance(text), attachments: [] };
        assert.equal(yield* resolveCodexComputerUse({ ...input, message }), "codex");
      }
      assert.deepEqual(
        requests,
        Array(prompts.length).fill({
          threadId: input.nativeThreadId,
          serverName: "cua_repl",
          detail: "toolsAndAuthOnly",
        }),
      );
    }),
  );

  it.effect("accepts the official desktop use case and direct control registrations", () =>
    Effect.gen(function* () {
      const { input } = fixture();
      const described = {
        ...unified,
        tools: {
          ...unified.tools,
          js: {
            name: "js",
            inputSchema: {},
            description: "Control desktop apps on macOS through Computer Use.",
          },
        },
      };
      for (const [active, expected] of [
        [described, ["cua_repl"]],
        [native, ["cua_repl", "computer-use"]],
        [legacy, ["cua_repl", "computer-use", "node_repl"]],
      ] as const) {
        const routes: string[] = [];
        const result = yield* resolveCodexComputerUse({
          ...input,
          list: ({ serverName }) => {
            routes.push(serverName!);
            return serverName === active.name
              ? Effect.succeed({ data: [active] })
              : Effect.fail("Server not registered on this thread");
          },
        });
        assert.equal(result, "codex");
        assert.deepEqual(routes, [...expected]);
        assert.isTrue(routes.every(isCodexComputerServer));
      }
    }),
  );

  it.effect(
    "recognizes the bundled unified app picker without trusting browser-only catalogs",
    () =>
      Effect.gen(function* () {
        const { input } = fixture();
        // The app-managed 26.1212.41730 catalog has no toolSurface on js.
        const intro =
          "Control native apps or browsers on the user’s computer by reading or operating UI.";
        const picker = 'let app = await cua.getApp("Example App");';
        const browser = 'let browser = await cua.getBrowser({ id: "iab" });';
        const inventory = (description: string) => ({
          ...unified,
          tools: {
            ...unified.tools,
            js: { name: "js", inputSchema: {}, description },
          },
        });
        const connected = inventory([intro, "", browser, picker].join("\n"));
        for (const data of [[connected], [tabs, connected]]) {
          assert.equal(
            yield* resolveCodexComputerUse({ ...input, list: () => Effect.succeed({ data }) }),
            "codex",
          );
        }
        for (const server of [
          inventory(intro + "\n" + browser),
          inventory("Control browsers only.\n" + picker),
          inventory(intro + "\n// No support for await cua.getApp(name)"),
          { ...connected, pluginId: null },
          { ...connected, pluginId: "unified-computer-use@custom" },
          {
            ...connected,
            tools: {
              ...connected.tools,
              js: {
                ...connected.tools.js,
                _meta: { "codex/toolSurface": { kind: "browserUse" } },
              },
            },
          },
        ]) {
          assert.equal(
            yield* resolveCodexComputerUse({
              ...input,
              list: () => Effect.succeed({ data: [tabs, server] }),
            }),
            "codex-unverified",
          );
        }
      }),
  );

  it.effect("reads a complete Codex 0.156.1 inventory once when serverName is ignored", () =>
    Effect.gen(function* () {
      const { input } = fixture();
      const decode = Schema.decodeUnknownSync(V2ListMcpServerStatusResponse);
      const browser = { ...legacy, pluginId: "browser@openai-bundled" };
      for (const servers of [
        [tabs, unified],
        [native, tabs],
        [tabs, legacy],
        [unified, browser, tabs],
      ]) {
        const result = decode({
          data: servers.map((server) => ({
            ...server,
            serverInfo: null,
            serverCapabilities: null,
            toolsError: null,
          })),
          nextCursor: null,
        });
        const requests: V2ListMcpServerStatusParams[] = [];
        const route = yield* resolveCodexComputerUse({
          ...input,
          list: (params) => {
            requests.push(params);
            return Effect.succeed(result);
          },
        });
        assert.equal(route, "codex");
        assert.deepEqual(requests, [
          { threadId: input.nativeThreadId, serverName: "cua_repl", detail: "toolsAndAuthOnly" },
        ]);
      }
    }),
  );

  it.effect(
    "refuses partial, ambiguous and browser-only inventories without repeating a full scan",
    () =>
      Effect.gen(function* () {
        const { input } = fixture();
        const browserOnly = {
          ...legacy,
          tools: {
            ...legacy.tools,
            js: { name: "js", inputSchema: {}, description: "Use Chrome." },
          },
        };
        const cases: V2ListMcpServerStatusResponse[] = [
          { data: [tabs] },
          { data: [tabs, unified], nextCursor: "more" },
          { data: [tabs, unified, unified] },
          { data: [tabs, legacy, { ...legacy, pluginId: null }] },
          { data: [tabs, legacy, unified] },
          { data: [tabs, browserOnly] },
          { data: [tabs, { ...legacy, pluginId: "browser@openai-bundled" }] },
          { data: [tabs, { ...legacy, pluginId: unified.pluginId }] },
          { data: [tabs, { ...legacy, httpOrigin: "https://untrusted.example" }] },
          { data: [tabs, { ...legacy, runtimeStatus: "starting", pluginId: null }] },
          {
            data: [
              tabs,
              { ...legacy, runtimeStatus: "starting" },
              { ...unified, runtimeStatus: "starting" },
            ],
          },
          { data: [tabs, { ...legacy, name: "custom-server" }] },
        ];
        for (const result of cases) {
          let calls = 0;
          const route = yield* resolveCodexComputerUse({
            ...input,
            list: () => {
              calls++;
              return Effect.succeed(result);
            },
          });
          assert.equal(route, "codex-unverified");
          assert.equal(calls, 1);
        }
      }),
  );

  it.effect(
    "waits for one trusted starting plugin when an older app-server ignores serverName",
    () =>
      Effect.gen(function* () {
        const { input } = fixture();
        for (const plugin of [unified, native, legacy]) {
          let calls = 0;
          const checking = yield* Effect.forkChild(
            resolveCodexComputerUse({
              ...input,
              list: () =>
                Effect.succeed({
                  data: [
                    tabs,
                    ++calls === 1 ? { ...plugin, runtimeStatus: "starting" as const } : plugin,
                  ],
                }),
            }),
          );
          yield* TestClock.adjust("150 millis");
          assert.equal(yield* Fiber.join(checking), "codex");
          assert.equal(calls, 2);
        }
      }),
  );

  it.effect("bounds full inventory retries and refuses a different plugin on the second read", () =>
    Effect.gen(function* () {
      const { input } = fixture();
      const starting = { ...unified, runtimeStatus: "starting" as const, tools: {} };
      for (const [next, expected] of [
        [[tabs, starting], 4],
        [[tabs, legacy], 2],
        [[tabs, unified, legacy], 2],
        [[tabs], 2],
      ] as const) {
        let calls = 0;
        const checking = yield* Effect.forkChild(
          resolveCodexComputerUse({
            ...input,
            list: () => Effect.succeed({ data: ++calls === 1 ? [tabs, starting] : [...next] }),
          }),
        );
        yield* TestClock.adjust("1250 millis");
        assert.equal(yield* Fiber.join(checking), "codex-unverified");
        assert.equal(calls, expected);
      }
    }),
  );

  it.effect("does no discovery for Tabs, paused or stopped turns", () =>
    Effect.gen(function* () {
      const { input, requests, setRoute } = fixture();
      for (const route of ["tabs", "paused", "released"] as const) {
        setRoute(route);
        assert.equal(yield* resolveCodexComputerUse(input), route);
      }
      assert.isEmpty(requests);
    }),
  );

  it.effect("supersedes stale controller instructions when the feature is switched off", () =>
    Effect.gen(function* () {
      const { input, requests, setRoute } = fixture();
      setRoute(undefined);
      const message = { text: "Review the code", attachments: [] };
      assert.isUndefined(yield* resolveCodexComputerUse({ ...input, message }));
      assert.equal(
        yield* resolveCodexComputerUse({ ...input, message, hadComputerContext: true }),
        "disabled",
      );
      // After a restart or ordinary turn the adapter can lose its last context entry.
      for (const text of ["@computer Open Notes", "/computer continue", "Use my computer"]) {
        assert.equal(
          yield* resolveCodexComputerUse({
            ...input,
            message: { text: appendWorkspaceAgentGuidance(text), attachments: [] },
          }),
          "disabled",
        );
      }
      assert.isEmpty(requests);
    }),
  );

  it.effect("keeps Stop in force through discovery for a new task, including after restart", () =>
    Effect.gen(function* () {
      const { input, requests } = fixture();
      let released = true;
      const readRoute: ComputerUseRouteReader = (options) => {
        if (options?.phase === "activate") released = false;
        if (options?.newTask) return "codex";
        return released ? ("released" as const) : ("codex" as const);
      };
      for (const text of [
        "continue",
        "@computer resume",
        "@computer click Save",
        "/computer retry the same window",
        "@computer click it again",
        "@computer open Report.tabs.json",
        "@computer Open the window I just stopped sharing",
        "@computer new task: click Save",
        "@computer open the last app",
        "@computer open this app",
        "@computer please switch to the app you were controlling",
        "@computer Launch it",
        "@computer Open the revoked document",
        "@computer open ...",
        "Use my computer again",
      ]) {
        const message = { text: appendWorkspaceAgentGuidance(text), attachments: [] };
        assert.equal(yield* resolveCodexComputerUse({ ...input, message, readRoute }), "released");
      }
      assert.equal(
        yield* resolveCodexComputerUse({ ...input, readRoute, continuation: true }),
        "released",
      );
      assert.isEmpty(requests);
      const fresh = { text: "@computer Open Calculator", attachments: [] };
      const declined = yield* resolveCodexComputerUse({
        ...input,
        readRoute,
        message: fresh,
        list: () => Effect.succeed({ data: [] }),
      });
      assert.equal(declined, "codex-unverified");
      assert.isTrue(released);
      assert.equal(
        yield* resolveCodexComputerUse({
          ...input,
          readRoute,
          message: { text: "@computer click Save", attachments: [] },
        }),
        "released",
      );
      assert.isEmpty(requests);
      assert.equal(
        yield* resolveCodexComputerUse({
          ...input,
          readRoute,
          message: {
            text: appendWorkspaceAgentGuidance("@computer Open Calculator"),
            attachments: [],
          },
        }),
        "codex",
      );
      assert.lengthOf(requests, 1);
      // A connected plugin can still reject turn/start. Only acceptance can release Stop.
      assert.isTrue(released);
    }),
  );

  it.effect("keeps pasted selectors, stale window references and surface attachments on Tabs", () =>
    Effect.gen(function* () {
      const { input, requests } = fixture();
      for (const message of [
        { text: "Take over window:abc-123", attachments: [] },
        { text: "@computer Open Calculator\n```\nwindow:abc-123\n```", attachments: [] },
        { text: "/computer resume the attached window", attachments: [] },
        { text: "@computer Retry the denied window", attachments: [] },
        { text: "Inspect Report.TABS.JSON", attachments: [] },
        { text: "Inspect the report", attachments: [{ name: "Report.tabs.json" }] },
        {
          text: "Inspect the report",
          attachments: [{ name: "Renamed.json", mimeType: "application/vnd.tabs.surface+json" }],
        },
        { text: "Use computer_snapshot", attachments: [] },
      ]) {
        assert.equal(yield* resolveCodexComputerUse({ ...input, message }), "tabs");
      }
      assert.isEmpty(requests);
    }),
  );

  it.effect(
    "does not query desktop capabilities during ordinary work, continuations or other workspace actions",
    () =>
      Effect.gen(function* () {
        const { input, requests } = fixture();
        for (const text of ["@browser Check the Work tab", "@devices Open both simulators"]) {
          const message = {
            ...projectProviderComposerPrompt(ProviderDriverKind.make("codex"), {
              text: appendWorkspaceAgentGuidance(text),
            }),
            attachments: [{ name: "Checkout.tabs.json" }],
          };
          assert.isUndefined(yield* resolveCodexComputerUse({ ...input, message }));
        }
        for (const text of [
          "@browser Run tests",
          "/devices Open app",
          "@dock Add preset",
          "continue",
          "@computer continue",
          "/computer pick up where you left off",
          "Refactor this renderer and run the tests",
          "Fix a bug in the desktop app",
          "Explain how computer use works",
          "Improve desktop control and add unit tests",
          "Compare Codex computer use to Tabs",
          "How do I turn on computer use?",
          "How do I use computer use?",
          "Do not use my computer. Explain how Tabs works.",
          "Please don't click Save in the desktop app.",
          "I use my Mac for this project.",
          "Explain how to use Codex computer use on macOS.",
          "Refactor code that lets agents use my desktop.",
          "Can you explain how to open Notes on my Mac?",
          "Open the README. I use my Mac for this project.",
          "Review this diff.\n<review_comment>\nUse my Mac to review the draft.\n</review_comment>",
          "Explain this snippet.\n```text\nUse my computer to open Notes\n```",
        ]) {
          const message = { text: appendWorkspaceAgentGuidance(text), attachments: [] };
          assert.isUndefined(yield* resolveCodexComputerUse({ ...input, message }));
        }
        assert.isUndefined(yield* resolveCodexComputerUse({ ...input, continuation: true }));
        assert.isEmpty(requests);
      }),
  );

  it.effect("ignores stale catalogs, impostors, errors and servers without desktop controls", () =>
    Effect.gen(function* () {
      const { input } = fixture();
      const candidates: V2ListMcpServerStatusResponse[] = [
        { data: [{ ...unified, pluginId: "computer-use@openai-bundled" }] },
        { data: [{ ...unified, pluginId: null }] },
        { data: [{ ...unified, pluginId: "unified-computer-use@custom" }] },
        { data: [{ ...unified, name: "computer-use" }] },
        {
          data: [
            {
              ...unified,
              tools: {
                ...unified.tools,
                js: {
                  name: "js",
                  inputSchema: {},
                  description: "App-managed browser automation runtime.",
                },
              },
            },
          ],
        },
        {
          data: [
            {
              ...unified,
              tools: {
                ...unified.tools,
                js: {
                  name: "js",
                  inputSchema: {},
                  description: "Control desktop apps on macOS through Computer Use.",
                  _meta: { "codex/toolSurface": { kind: "browserUse" } },
                },
              },
            },
          ],
        },
        { data: [] },
        { data: [native, native] },
        { data: [native], nextCursor: "more" },
        { data: [{ ...native, runtimeStatus: "failed" }] },
        { data: [{ ...native, runtimeStatus: null }] },
        { data: [{ ...native, authStatus: "notLoggedIn" }] },
        { data: [{ ...native, httpOrigin: "https://untrusted.test" }] },
        { data: [{ ...native, toolsError: "An untrusted message" }] },
        { data: [{ ...native, name: "t3-code" }] },
        { data: [{ ...native, pluginId: "computer-use@custom" }] },
        {
          data: [
            {
              ...native,
              pluginId: null,
              serverInfo: {
                name: "computer-use@openai-bundled",
                version: "1",
              },
            },
          ],
        },
        { data: [{ ...native, tools: { node_repl: { name: "node_repl", inputSchema: {} } } }] },
        { data: [{ ...native, tools: { click: { name: "click", inputSchema: {} } } }] },
        { data: [{ ...native, tools: { ...tools, click: { name: "other", inputSchema: {} } } }] },
      ];
      for (const result of candidates) {
        assert.equal(
          yield* resolveCodexComputerUse({
            ...input,
            list: () => Effect.succeed(result),
          }),
          "codex-unverified",
        );
      }
      assert.equal(
        yield* resolveCodexComputerUse({
          ...input,
          list: () => Effect.fail("No supported protocol"),
        }),
        "codex-unverified",
      );
    }),
  );

  it.effect(
    "allows a slow first status reply and briefly rechecks an official plugin that is starting",
    () =>
      Effect.gen(function* () {
        const { input, requests } = fixture();
        const late = yield* Effect.forkChild(
          resolveCodexComputerUse({
            ...input,
            list: (params) => input.list(params).pipe(Effect.delay("650 millis")),
          }),
        );
        yield* TestClock.adjust("700 millis");
        assert.equal(yield* Fiber.join(late), "codex");
        assert.lengthOf(requests, 1);

        const startupRequests: V2ListMcpServerStatusParams[] = [];
        const start = yield* Effect.forkChild(
          resolveCodexComputerUse({
            ...input,
            list: (params) => {
              startupRequests.push(params);
              return Effect.succeed({
                data: [
                  startupRequests.length === 1
                    ? { ...unified, runtimeStatus: "starting" as const, tools: {} }
                    : unified,
                ],
              });
            },
          }),
        );
        yield* TestClock.adjust("300 millis");
        assert.equal(yield* Fiber.join(start), "codex");
        assert.deepEqual(startupRequests, [requests[0], requests[0]]);
      }),
  );

  it.effect(
    "does not retry lookalikes or continue startup checks after the user takes control",
    () =>
      Effect.gen(function* () {
        const { input, setRoute } = fixture();
        const starting = { ...unified, runtimeStatus: "starting" as const };
        const calls: string[] = [];
        const lookup = (server: V2ListMcpServerStatusResponse["data"][number]) =>
          resolveCodexComputerUse({
            ...input,
            list: (params) => {
              calls.push(params.serverName ?? "");
              return Effect.succeed({ data: [server] });
            },
          });
        for (const server of [
          { ...starting, pluginId: "unified-computer-use@custom" },
          { ...starting, httpOrigin: "https://untrusted.example" },
          { ...starting, authStatus: "notLoggedIn" as const },
          { ...starting, toolsError: "Unavailable" },
          { ...starting, runtimeStatus: "notStarted" as const },
          { ...starting, runtimeStatus: "failed" as const },
        ]) {
          calls.length = 0;
          assert.equal(yield* lookup(server), "codex-unverified");
          assert.deepEqual(calls, ["cua_repl", "computer-use", "node_repl"]);
        }
        for (const route of ["paused", "released", "tabs", undefined] as const) {
          setRoute("codex");
          calls.length = 0;
          const changing = yield* Effect.forkChild(lookup(starting));
          yield* TestClock.adjust("50 millis");
          setRoute(route);
          yield* TestClock.adjust("300 millis");
          assert.equal(yield* Fiber.join(changing), route ?? "disabled");
          assert.deepEqual(calls, ["cua_repl"]);
        }
      }),
  );

  it.effect("caps starting checks and shares the deadline across reads and backoff", () =>
    Effect.gen(function* () {
      const { input } = fixture();
      for (const latency of [0, 500]) {
        const calls: string[] = [];
        const checking = yield* Effect.forkChild(
          resolveCodexComputerUse({
            ...input,
            list: ({ serverName }) => {
              calls.push(serverName ?? "");
              const data =
                serverName === unified.name
                  ? [{ ...unified, runtimeStatus: "starting" as const }]
                  : [];
              return Effect.succeed({ data }).pipe(Effect.delay(latency));
            },
          }),
        );
        yield* TestClock.adjust("1250 millis");
        assert.equal(yield* Fiber.join(checking), "codex-unverified");
        assert.deepEqual(
          calls,
          latency === 0
            ? ["cua_repl", "cua_repl", "cua_repl", "cua_repl", "computer-use", "node_repl"]
            : ["cua_repl", "cua_repl"],
        );
      }
    }),
  );

  it.effect("bounds discovery and rechecks control after an in-flight preference change", () =>
    Effect.gen(function* () {
      const { input, setRoute } = fixture();
      const stalled = yield* Effect.forkChild(
        resolveCodexComputerUse({
          ...input,
          list: () => Effect.never,
        }),
      );
      yield* TestClock.adjust("1250 millis");
      assert.equal(yield* Fiber.join(stalled), "codex-unverified");
      for (const route of ["paused", "released", "tabs", undefined] as const) {
        setRoute("codex");
        const result = yield* resolveCodexComputerUse({
          ...input,
          list: () =>
            Effect.sync(() => {
              setRoute(route);
              return { data: [unified] };
            }),
        });
        assert.equal(result, route ?? "disabled");
      }
    }),
  );
});

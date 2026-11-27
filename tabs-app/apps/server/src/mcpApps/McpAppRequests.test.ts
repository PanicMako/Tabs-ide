import {
  ProviderDriverKind,
  ProviderSessionId,
  ProviderThreadId,
  ThreadId,
  TurnItemId,
  type McpAppRequestError,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2TurnItem,
} from "@tabs/contracts";
import { assert, describe, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import type { ProviderMcpApps } from "../orchestration-v2/ProviderAdapter.ts";
import * as ProviderSessionManager from "../orchestration-v2/ProviderSessionManager.ts";
import * as McpAppModelContext from "./McpAppModelContext.ts";
import { makeMcpAppRequests } from "./McpAppRequests.ts";

const threadId = ThreadId.make("thread-app");
const itemId = TurnItemId.make("item-app");
const providerThreadId = ProviderThreadId.make("provider-thread-app");
const providerSessionId = ProviderSessionId.make("provider-session-app");
const forkId = ThreadId.make("thread-fork");
const unrelatedId = ThreadId.make("thread-unrelated");
const deletedForkId = ThreadId.make("thread-deleted-fork");
const deepForkId = (depth: number) => ThreadId.make(`thread-deep-${depth}`);
const deepParent = (id: ThreadId): ThreadId | null => {
  const match = /^thread-deep-(\d+)$/.exec(id);
  if (match === null) return null;
  const depth = Number(match[1]);
  return depth === 1 ? threadId : deepForkId(depth - 1);
};

const appItem = (
  output: unknown,
  overrides: Partial<OrchestrationV2TurnItem> = {},
): OrchestrationV2TurnItem =>
  ({
    id: itemId,
    threadId,
    runId: null,
    nodeId: null,
    providerThreadId,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 0,
    status: "completed",
    title: null,
    startedAt: null,
    completedAt: null,
    updatedAt: DateTime.makeUnsafe(0),
    type: "dynamic_tool",
    toolName: "weather.get_weather",
    input: {},
    output,
    ...overrides,
  }) as OrchestrationV2TurnItem;

const app = {
  attachmentId: "thread-app-00000000-0000-0000-0000-000000000000-html",
  server: "weather",
  tool: "get_weather",
  resourceUri: "ui://weather/dashboard",
};

const storedContext = new Map<string, string>();

function makeRequests(input: {
  readonly item: OrchestrationV2TurnItem | null;
  readonly mcpApps?: ProviderMcpApps;
  readonly live?: boolean;
}) {
  return Effect.provide(
    makeMcpAppRequests,
    Layer.mergeAll(
      Layer.mock(McpAppModelContext.McpAppModelContext)({
        set: (entry) =>
          Effect.sync(() => {
            const key = `${entry.threadId}/${entry.itemId}`;
            if (entry.text.trim() === "") storedContext.delete(key);
            else storedContext.set(key, entry.text);
          }),
      }),
      Layer.mock(Orchestrator.OrchestratorV2)({
        getTurnItem: () => Effect.succeed(input.item),
        getThreadRecords: (id: ThreadId) =>
          Effect.succeed({
            thread: {
              deletedAt: id === deletedForkId ? DateTime.makeUnsafe(1) : null,
              archivedAt: null,
              lineage:
                deepParent(id) !== null
                  ? {
                      parentThreadId: deepParent(id),
                      relationshipToParent: "fork",
                      rootThreadId: threadId,
                    }
                  : id === forkId || id === deletedForkId
                    ? {
                        parentThreadId: threadId,
                        relationshipToParent: "fork",
                        rootThreadId: threadId,
                      }
                    : { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
            },
            providerThreads: [
              {
                id: providerThreadId,
                appThreadId: threadId,
                providerSessionId,
              } as OrchestrationV2ProviderThread,
            ],
          } as never),
      }),
      Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({
        get: () =>
          Effect.succeed(
            input.live === false
              ? Option.none()
              : Option.some(
                  (input.mcpApps === undefined
                    ? {}
                    : {
                        mcpApps: input.mcpApps,
                      }) as never,
                ),
          ),
      }),
    ),
  );
}

const errorDetail = <A, R>(effect: Effect.Effect<A, McpAppRequestError, R>) =>
  effect.pipe(
    Effect.flip,
    Effect.map((error) => error.detail),
  );

describe("McpAppRequests updateModelContext", () => {
  it.effect("keeps each app's latest model context, without a live session", () =>
    Effect.gen(function* () {
      const requests = yield* makeRequests({ item: appItem({ tabsMcpApp: app }), live: false });
      const own = { threadId, itemId, conversationThreadId: threadId };
      yield* requests.updateModelContext({
        ...own,
        content: [{ type: "text", text: "  indented value  " }],
      });
      assert.equal(storedContext.get(`${threadId}/${itemId}`), "  indented value  ");
      yield* requests.updateModelContext({
        ...own,
        content: [{ type: "text", text: "Filtered to overdue" }],
        structuredContent: { filter: "overdue" },
      });
      assert.equal(
        storedContext.get(`${threadId}/${itemId}`),
        'Filtered to overdue\n{"filter":"overdue"}',
      );
      assert.equal(
        yield* errorDetail(
          requests.updateModelContext({ ...own, content: [{ type: "image", data: "x" }] }),
        ),
        "Only text and structured content are supported.",
      );
      assert.equal(
        yield* errorDetail(
          requests.updateModelContext({
            ...own,
            content: [{ type: "text", text: "表".repeat(6000) }],
          }),
        ),
        "Model context is too large.",
      );
      yield* requests.updateModelContext(own);
      assert.isFalse(storedContext.has(`${threadId}/${itemId}`));
    }),
  );

  it.effect(
    "stores a fork's model context under the fork, and refuses unrelated or deleted threads",
    () =>
      Effect.gen(function* () {
        const requests = yield* makeRequests({ item: appItem({ tabsMcpApp: app }), live: false });
        const content = [{ type: "text", text: "Seen from the fork" }];
        yield* requests.updateModelContext({
          threadId,
          itemId,
          conversationThreadId: forkId,
          content,
        });
        assert.equal(storedContext.get(`${forkId}/${itemId}`), "Seen from the fork");
        assert.isFalse(storedContext.has(`${threadId}/${itemId}`));
        assert.equal(
          yield* errorDetail(
            requests.updateModelContext({
              threadId,
              itemId,
              conversationThreadId: unrelatedId,
              content,
            }),
          ),
          "This tool call has no MCP App.",
        );
        assert.equal(
          yield* errorDetail(
            requests.updateModelContext({
              threadId,
              itemId,
              conversationThreadId: deletedForkId,
              content,
            }),
          ),
          "This tool call has no MCP App.",
        );
        yield* requests.updateModelContext({
          threadId,
          itemId,
          conversationThreadId: deepForkId(70),
          content,
        });
        assert.isTrue(storedContext.has(`${deepForkId(70)}/${itemId}`));
      }),
  );

  it.effect("rejects missing, non-completed, or non-app producing items", () =>
    Effect.gen(function* () {
      const own = {
        threadId,
        itemId,
        conversationThreadId: threadId,
        content: [{ type: "text", text: "x" }],
      };
      const missing = yield* makeRequests({ item: null, live: false });
      assert.equal(
        yield* errorDetail(missing.updateModelContext(own)),
        "This tool call has no MCP App.",
      );
      const incomplete = yield* makeRequests({
        item: appItem({ tabsMcpApp: app }, { status: "running" }),
        live: false,
      });
      assert.equal(
        yield* errorDetail(incomplete.updateModelContext(own)),
        "This tool call has no MCP App.",
      );
      const nonApp = yield* makeRequests({
        item: appItem({ result: { content: [] } }),
        live: false,
      });
      assert.equal(
        yield* errorDetail(nonApp.updateModelContext(own)),
        "This tool call has no MCP App.",
      );
    }),
  );
});

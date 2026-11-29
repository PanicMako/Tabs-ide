import { ProviderInstanceId, ThreadId, TurnItemId } from "@tabs/contracts";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import * as CodexAdapterV2 from "../orchestration-v2/Adapters/CodexAdapterV2.ts";
import * as McpAppModelContext from "./McpAppModelContext.ts";

describe("MCP App model context Codex delivery", () => {
  it.effect("formats provider keys and tolerates store read errors", () =>
    Effect.gen(function* () {
      const ok = yield* McpAppModelContext.forProvider(
        {
          set: () => Effect.void,
          forThread: () =>
            Effect.succeed([
              {
                itemId: "item:1/abc",
                server: "todos",
                tool: "list_todos",
                text: "Filtered to overdue",
              },
            ]),
        },
        ThreadId.make("thread-1"),
      );
      assert.deepEqual(ok, [{ key: "mcp_app_item_1_abc", text: "Filtered to overdue" }]);

      const failed = yield* McpAppModelContext.forProvider(
        {
          set: () => Effect.void,
          forThread: () => Effect.fail(new McpAppModelContext.McpAppModelContextError({})),
        },
        ThreadId.make("thread-1"),
      );
      assert.deepEqual(failed, []);
    }),
  );

  it.effect("sends MCP app model context as untrusted Codex additionalContext", () =>
    Effect.gen(function* () {
      const policy = { runtimeMode: "full-access", interactionMode: "default", cwd: null } as const;
      const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" };
      const appContext = [
        { key: `mcp_app_${TurnItemId.make("item-1")}`, text: "Filtered to overdue" },
      ];
      const alone = yield* CodexAdapterV2.buildCodexTurnStartParams({
        nativeThreadId: "native-app-context",
        codexInput: [{ type: "text", text: "what's on my list?" }],
        runtimePolicy: policy,
        modelSelection,
        appContext,
      });
      assert.deepEqual(alone.additionalContext, {
        "mcp_app_item-1": { kind: "untrusted", value: "Filtered to overdue" },
      });

      const withT3 = yield* CodexAdapterV2.buildCodexTurnStartParams({
        nativeThreadId: "native-app-context",
        codexInput: [{ type: "text", text: "what's on my list?" }],
        runtimePolicy: policy,
        modelSelection,
        hasT3Mcp: true,
        appContext,
      });
      assert.deepEqual(withT3.additionalContext?.["mcp_app_item-1"], {
        kind: "untrusted",
        value: "Filtered to overdue",
      });
      assert.isTrue(Object.keys(withT3.additionalContext ?? {}).length > 1);
    }),
  );
});

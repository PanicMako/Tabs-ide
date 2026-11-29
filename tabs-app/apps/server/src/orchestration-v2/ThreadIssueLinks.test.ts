import { assert, it } from "@effect/vitest";
import {
  CommandId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
} from "@tabs/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { listLinkedIssueThreads } from "../issue/linkedThreads.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import * as Orchestrator from "./Orchestrator.ts";
import type { ProviderAdapterV2Shape } from "./ProviderAdapter.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";

const projectId = ProjectId.make("issue-links-project");
const threadId = ThreadId.make("issue-links-thread");
const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" };
const database = SqlitePersistence.layerMemory;
const adapters = ProviderAdapterRegistry.layerFromAdapters([
  {
    instanceId: modelSelection.instanceId,
    driver: ProviderDriverKind.make("codex"),
    getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
    planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
    openSession: () => Effect.die("issue links do not start provider execution"),
  } as ProviderAdapterV2Shape,
]);
const orchestrator = ProviderReplayHarness.layerWithRegistry(
  { name: "thread-issue-links" },
  adapters,
  { databaseLayer: database, runEffectWorker: false },
);

it.layer(Layer.mergeAll(database, orchestrator))("linked issues", (it) => {
  it.effect(
    "preserves legacy links and independently adds or removes canonical issue identities",
    () =>
      Effect.gen(function* () {
        const service = yield* Orchestrator.OrchestratorV2;
        const sql = yield* SqlClient.SqlClient;
        const now = "2026-11-27T00:00:00.000Z";
        yield* sql`
        INSERT INTO projection_projects (
          project_id, title, workspace_root, scripts_json, created_at, updated_at
        ) VALUES (${projectId}, 'Issues', '/tmp/issue-links', '[]', ${now}, ${now})
      `;
        const first = {
          projectId,
          tracker: "github",
          host: "github.com",
          scope: "tabs/tabs",
          key: "1",
        } as const;
        const second = { ...first, key: "2" };
        const third = { ...first, key: "3" };
        yield* service.dispatch({
          type: "thread.create",
          commandId: CommandId.make("issue-thread-create"),
          threadId,
          projectId,
          title: "Issue links",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          linkedIssue: first,
        });
        const link = (ref: typeof second, request: string) =>
          service.dispatch({
            type: "thread.issue.link",
            commandId: CommandId.make(request),
            threadId,
            issue: { ref, displayKey: `#${ref.key}`, title: `Issue ${ref.key}` },
          });
        yield* Effect.all([link(second, "issue-add-second"), link(third, "issue-add-third")], {
          concurrency: 2,
        });
        yield* link(second, "issue-add-second-duplicate");
        const afterLink = yield* service.getThreadShell(threadId);
        assert.deepEqual(afterLink?.issueLinks?.map((item) => item.ref.key).toSorted(), [
          "1",
          "2",
          "3",
        ]);
        assert.equal(afterLink?.linkedIssue?.key, "1");
        assert.deepEqual(
          (yield* listLinkedIssueThreads({ ...third, host: "GitHub.COM" })).threads.map(
            (item) => item.id,
          ),
          [threadId],
        );
        yield* service.dispatch({
          type: "thread.metadata.update",
          commandId: CommandId.make("issue-unlink-legacy"),
          threadId,
          linkedIssue: null,
          expectedLinkedIssue: first,
        });
        assert.deepEqual(
          (yield* service.getThreadShell(threadId))?.issueLinks
            ?.map((item) => item.ref.key)
            .toSorted(),
          ["2", "3"],
        );
        yield* service.dispatch({
          type: "thread.issue.unlink",
          commandId: CommandId.make("issue-unlink-nonprimary"),
          threadId,
          issue: { ...third, scope: "TABS/TABS" },
        });
        assert.deepEqual(
          (yield* service.getThreadShell(threadId))?.issueLinks?.map((item) => item.ref.key),
          ["2"],
        );
        assert.deepEqual((yield* listLinkedIssueThreads(third)).threads, []);
      }),
  );
});

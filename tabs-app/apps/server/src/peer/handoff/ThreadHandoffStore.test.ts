import { EnvironmentId, RunId, ThreadId, TurnItemId } from "@tabs/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { describe, expect, it } from "@effect/vitest";

import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { layer, layerMemory, ThreadHandoffStore } from "./ThreadHandoffStore.ts";

describe("ThreadHandoffStore", () => {
  const runSuite = (testLayer: typeof layerMemory) =>
    Effect.gen(function* () {
      const store = yield* ThreadHandoffStore;
      const threadId = ThreadId.makeUnsafe("thread-1");
      const envId = EnvironmentId.makeUnsafe("env-remote");
      const reqId = TurnItemId.makeUnsafe("turn-item:req-1");
      const now = yield* DateTime.now;

      yield* store.upsertRequest({
        id: reqId,
        threadId,
        runId: RunId.makeUnsafe("run-1"),
        nodeId: null,
        environmentId: envId,
        label: "Remote",
        handoffStatus: "pending",
        createdAt: now,
        updatedAt: now,
      });

      yield* store.compareAndSetHandoff({
        threadId,
        expected: null,
        handoff: {
          state: "pending",
          handoffId: "h-1",
          environmentId: envId,
          label: "Remote",
        },
        acceptRequestId: reqId,
      });

      expect(yield* store.listPendingOrDepartingThreadIds()).toEqual([threadId]);
      const accepted = (yield* store.listRequests(threadId))[0];
      expect(accepted?.handoffStatus).toBe("accepted");
      expect(accepted?.acceptedHandoffId).toBe("h-1");

      const conflict = yield* store
        .compareAndSetHandoff({
          threadId,
          expected: null,
          handoff: null,
        })
        .pipe(Effect.result);
      expect(conflict._tag).toBe("Failure");

      yield* store.compareAndSetHandoff({
        threadId,
        expected: "pending",
        handoff: {
          state: "failed",
          handoffId: "h-1",
          environmentId: envId,
          label: "Remote",
          lastError: "upload lost",
        },
      });
      expect(yield* store.listPendingOrDepartingThreadIds()).toEqual([]);
      expect((yield* store.listRequests(threadId))[0]?.failure).toBe("upload lost");

      const importedThread = ThreadId.makeUnsafe("thread:import:abc123");
      yield* store.setImportedMetadata(importedThread, {
        linkOrigin: { sessionId: "sess-1", label: "Mac", access: "operate" },
        movedSubagentBranches: ["t3code/moved/h1/1-sub"],
      });
      expect(yield* store.adoptLinkOrigin(importedThread)).toBe(true);
      expect(yield* store.adoptLinkOrigin(importedThread)).toBe(false);
      expect((yield* store.getImportedMetadata(importedThread))?.linkOrigin?.adopted).toBe(true);
    }).pipe(Effect.provide(testLayer));

  it.effect("persists state, requests, and adoption in memory layer", () => runSuite(layerMemory));

  it.effect("persists state, requests, and adoption in SQLite layer", () =>
    runSuite(layer.pipe(Layer.provide(SqlitePersistence.layerMemory)) as never),
  );
});

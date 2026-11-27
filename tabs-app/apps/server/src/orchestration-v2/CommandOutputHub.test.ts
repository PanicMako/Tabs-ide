import { assert, it } from "@effect/vitest";
import {
  ThreadId,
  TurnItemId,
  type OrchestrationV2StoredEvent,
  type OrchestrationV2TurnItem,
} from "@tabs/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { CommandOutputHub, layer } from "./CommandOutputHub.ts";
import { EventSinkV2 } from "./EventSink.ts";
import { ProjectionStoreV2 } from "./ProjectionStore.ts";

const target = { threadId: ThreadId.make("thread"), itemId: TurnItemId.make("item") };
const updatedAt = DateTime.makeUnsafe("2026-01-01T00:00:00Z");
const command = {
  id: target.itemId,
  threadId: target.threadId,
  type: "command_execution",
  status: "running",
  updatedAt,
} as OrchestrationV2TurnItem;

it.live("streams a scoped tail and replaces it with final persisted output", () =>
  Effect.gen(function* () {
    const events = yield* Queue.unbounded<OrchestrationV2StoredEvent>();
    const frames = yield* Queue.unbounded<unknown>();
    const hubLayer = layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(EventSinkV2)({
            latestSequence: () => Effect.succeed(4),
            stream: (input) => {
              assert.equal(input?.threadId, target.threadId);
              assert.equal(input?.afterSequence, 4);
              return Stream.fromQueue(events);
            },
          }),
          Layer.mock(ProjectionStoreV2)({
            getTurnItem: ({ threadId, itemId }) =>
              Effect.succeed(
                threadId === target.threadId && itemId === target.itemId ? command : null,
              ),
          }),
        ),
      ),
    );
    yield* Effect.gen(function* () {
      const hub = yield* CommandOutputHub;
      yield* hub.append({ ...target, threadId: ThreadId.make("foreign") }, "private");
      yield* hub.append(target, "\x1b[32mhello\x1b[0m");
      yield* hub.subscribe(target).pipe(
        Stream.runForEach((frame) => Queue.offer(frames, frame)),
        Effect.forkScoped,
      );
      assert.deepEqual(yield* Queue.take(frames), {
        text: "hello",
        running: true,
        truncated: false,
      });
      yield* Queue.offer(events, {
        sequence: 5,
        event: {
          type: "turn-item.updated",
          payload: { ...command, status: "completed", output: "authoritative result" },
        },
      } as OrchestrationV2StoredEvent);
      assert.deepEqual(yield* Queue.take(frames), {
        text: "authoritative result",
        running: false,
        truncated: false,
      });
      const error = yield* hub
        .subscribe({ ...target, threadId: ThreadId.make("foreign") })
        .pipe(Stream.runCollect, Effect.flip);
      assert.equal(error.message, "No such command.");
    }).pipe(Effect.provide(hubLayer));
  }).pipe(Effect.scoped),
);

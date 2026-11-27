import {
  isOrchestrationV2WorkActive,
  OrchestrationV2CommandOutputError,
  type OrchestrationV2CommandOutputFrame,
  type OrchestrationV2SubscribeCommandOutputInput,
  type OrchestrationV2TurnItem,
} from "@tabs/contracts";
import { stripVTControlCharacters } from "node:util";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { EventSinkV2 } from "./EventSink.ts";
import { ProjectionStoreV2 } from "./ProjectionStore.ts";

const MAX_OUTPUT_CHARS = 64 * 1024;
const MAX_COMMANDS = 64;

type CommandTarget = OrchestrationV2SubscribeCommandOutputInput;
type CommandItem = Extract<OrchestrationV2TurnItem, { type: "command_execution" }>;
type Tail = { text: string; truncated: boolean };

function boundedOutput(text: string, truncated = false): Tail {
  const cut = Math.max(0, text.length - MAX_OUTPUT_CHARS);
  if (cut === 0) return { text, truncated };
  const first = text.charCodeAt(cut);
  return { text: text.slice(cut + Number(first >= 0xdc00 && first <= 0xdfff)), truncated: true };
}

const targetKey = ({ threadId, itemId }: CommandTarget) => JSON.stringify([threadId, itemId]);
const isTargetCommand = (
  item: OrchestrationV2TurnItem,
  target: CommandTarget,
): item is CommandItem => item.id === target.itemId && item.type === "command_execution";

export class CommandOutputHub extends Context.Service<
  CommandOutputHub,
  {
    readonly append: (target: CommandTarget, chunk: string) => Effect.Effect<void>;
    readonly subscribe: (
      target: CommandTarget,
    ) => Stream.Stream<OrchestrationV2CommandOutputFrame, OrchestrationV2CommandOutputError>;
  }
>()("tabs/orchestration-v2/CommandOutputHub") {}

export const layer = Layer.effect(
  CommandOutputHub,
  Effect.gen(function* () {
    const events = yield* EventSinkV2;
    const projection = yield* ProjectionStoreV2;
    const tails = new Map<string, Tail>();
    const observers = new Map<string, Set<Queue.Queue<void>>>();

    const append = (target: CommandTarget, chunk: string) =>
      Effect.suspend(() => {
        if (chunk.length === 0) return Effect.void;
        const key = targetKey(target);
        const previous = tails.get(key);
        const clipped = boundedOutput(chunk);
        const tail = boundedOutput(
          (clipped.truncated ? "" : (previous?.text ?? "")) + clipped.text,
          clipped.truncated || previous?.truncated === true,
        );
        tails.delete(key);
        tails.set(key, tail);
        if (tails.size > MAX_COMMANDS) {
          const oldest = tails.keys().next();
          if (!oldest.done) tails.delete(oldest.value);
        }
        return Effect.forEach(observers.get(key) ?? [], (wake) => Queue.offer(wake, undefined), {
          discard: true,
        });
      });

    const subscribe = (target: CommandTarget) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const key = targetKey(target);
          const wake = yield* Queue.sliding<void>(1);
          const watching = observers.get(key) ?? new Set<Queue.Queue<void>>();
          watching.add(wake);
          observers.set(key, watching);
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              watching.delete(wake);
              if (watching.size === 0) observers.delete(key);
            }),
          );
          const start = yield* events.latestSequence({ threadId: target.threadId });
          const initial = yield* projection.getTurnItem(target);
          if (initial === null || !isTargetCommand(initial, target)) {
            return yield* new OrchestrationV2CommandOutputError({
              threadId: target.threadId,
              message: "No such command.",
            });
          }

          let saved = initial;
          let streamLost = false;
          if (isOrchestrationV2WorkActive(initial.status)) {
            yield* events
              .stream({
                threadId: target.threadId,
                afterSequence: start,
                eventType: "turn-item.updated",
              })
              .pipe(
                Stream.runForEach(({ event }) => {
                  if (event.type !== "turn-item.updated" || !isTargetCommand(event.payload, target))
                    return Effect.void;
                  const item = event.payload;
                  return Effect.suspend(() => {
                    if (!isOrchestrationV2WorkActive(saved.status)) return Effect.void;
                    if (item.updatedAt.epochMilliseconds < saved.updatedAt.epochMilliseconds)
                      return Effect.void;
                    saved = item;
                    return Queue.offer(wake, undefined);
                  });
                }),
                Effect.catch(() =>
                  Effect.sync(() => {
                    streamLost = true;
                  }).pipe(Effect.andThen(Queue.offer(wake, undefined))),
                ),
                Effect.forkScoped,
              );
          }
          yield* Queue.offer(wake, undefined);
          let first = true;
          return Stream.fromEffectRepeat(
            Effect.gen(function* () {
              yield* Queue.take(wake);
              if (!first) yield* Effect.sleep("100 millis");
              first = false;
              if (streamLost) {
                return yield* new OrchestrationV2CommandOutputError({
                  threadId: target.threadId,
                  message: "The command output stream disconnected.",
                });
              }
              const running = isOrchestrationV2WorkActive(saved.status);
              const live = tails.get(key);
              const tail =
                (running ? live : undefined) ??
                (saved.output === undefined && live !== undefined
                  ? live
                  : boundedOutput(saved.output ?? ""));
              return {
                text: stripVTControlCharacters(tail.text),
                truncated: tail.truncated,
                running,
              };
            }),
          ).pipe(Stream.takeUntil((frame) => !frame.running));
        }).pipe(
          Effect.mapError((cause) =>
            cause instanceof OrchestrationV2CommandOutputError
              ? cause
              : new OrchestrationV2CommandOutputError({
                  threadId: target.threadId,
                  message: "Could not read command output.",
                }),
          ),
        ),
      );

    return CommandOutputHub.of({ append, subscribe });
  }),
);

import { randomUUID } from "node:crypto";

import {
  type RelayAppliedOp,
  type RelayItem,
  RelayItemId,
  RelayNotebookError,
  type RelayNotebookSnapshot,
  type RelayOp,
} from "@tabs/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as Scheduler from "../scheduling/Scheduler.ts";
import {
  createAsUpdate,
  dueReminders,
  newRelayItem,
  RELAY_DONE_RETENTION_MS,
  type RelayWriteContext,
  updatedRelayItem,
  visibleRelayItems,
} from "./relayNotebookLogic.ts";
import { RelayNotebookStore, layer as layerStore } from "./RelayNotebookStore.ts";

/** Fired reminder ids kept for clients that reconnect, so each toasts once. */
const FIRED_RING = 50;

export class RelayNotebookService extends Context.Service<
  RelayNotebookService,
  {
    readonly snapshot: Effect.Effect<RelayNotebookSnapshot, RelayNotebookError>;
    /** The current snapshot, then a fresh one after every change. */
    readonly subscribe: Stream.Stream<RelayNotebookSnapshot, RelayNotebookError>;
    /** Applies ops in order, all under one lock. Stops at the first op that cannot apply. */
    readonly apply: (
      ops: ReadonlyArray<RelayOp>,
      context: Omit<RelayWriteContext, "now">,
    ) => Effect.Effect<ReadonlyArray<RelayAppliedOp>, RelayNotebookError>;
  }
>()("tabs/relayNotebook/RelayNotebookService") {}

const fail = (message: string) => new RelayNotebookError({ message });

const make = Effect.gen(function* () {
  const store = yield* RelayNotebookStore;
  const scheduler = yield* Scheduler.Scheduler;
  const lock = yield* Semaphore.make(1);
  const fired = yield* Ref.make<ReadonlyArray<RelayItem["id"]>>([]);
  // Sliding(1): every signal triggers a full snapshot, so only the latest matters.
  const changes = yield* PubSub.sliding<void>(1);
  const notifyChanged = PubSub.publish(changes, undefined).pipe(Effect.asVoid);

  const nowIso = Clock.currentTimeMillis.pipe(Effect.map((ms) => new Date(ms).toISOString()));

  const snapshot = Effect.gen(function* () {
    const nowMs = yield* Clock.currentTimeMillis;
    const items = yield* store.list;
    return {
      items: visibleRelayItems(items, nowMs),
      fired: yield* Ref.get(fired),
    } satisfies RelayNotebookSnapshot;
  });

  const subscribe = Stream.unwrap(
    Effect.gen(function* () {
      const subscription = yield* PubSub.subscribe(changes);
      return Stream.concat(
        Stream.fromEffect(snapshot),
        Stream.fromSubscription(subscription).pipe(Stream.mapEffect(() => snapshot)),
      );
    }),
  );

  const applyOne = (
    byId: Map<string, RelayItem>,
    op: RelayOp,
    context: RelayWriteContext,
  ): Effect.Effect<RelayAppliedOp, RelayNotebookError> =>
    Effect.gen(function* () {
      switch (op.op) {
        case "create": {
          const projectId = op.projectId === undefined ? context.defaultProjectId : op.projectId;
          const existing =
            op.externalKey === undefined || op.externalKey === null
              ? undefined
              : [...byId.values()].find(
                  (item) => item.externalKey === op.externalKey && item.projectId === projectId,
                );
          if (existing !== undefined) {
            return yield* applyOne(byId, createAsUpdate(existing, op), context);
          }
          const item = newRelayItem(RelayItemId.make(`relay_${randomUUID()}`), op, context);
          yield* store.put(item);
          byId.set(item.id, item);
          return { op: "created", item, previous: null } as const;
        }
        case "update": {
          const previous = byId.get(op.id);
          if (previous === undefined) return yield* fail(`No Relay item ${op.id}.`);
          const item = updatedRelayItem(previous, op, context.now);
          yield* store.put(item);
          byId.set(item.id, item);
          return { op: "updated", item, previous } as const;
        }
        case "delete": {
          const previous = byId.get(op.id);
          if (previous === undefined) return yield* fail(`No Relay item ${op.id}.`);
          yield* store.remove(op.id);
          byId.delete(op.id);
          return { op: "deleted", item: previous, previous } as const;
        }
        case "restore": {
          const previous = byId.get(op.item.id) ?? null;
          yield* store.put(op.item);
          byId.set(op.item.id, op.item);
          return { op: "restored", item: op.item, previous } as const;
        }
      }
    });

  const apply: RelayNotebookService["Service"]["apply"] = (ops, partial) =>
    lock.withPermit(
      Effect.gen(function* () {
        const context = { ...partial, now: yield* nowIso };
        const byId = new Map((yield* store.list).map((item) => [item.id as string, item]));
        const applied: RelayAppliedOp[] = [];
        for (const op of ops) applied.push(yield* applyOne(byId, op, context));
        return applied;
      }).pipe(Effect.ensuring(ops.length > 0 ? notifyChanged : Effect.void)),
    );

  /** Marks due reminders delivered; clients toast the ids in `fired`. */
  const deliverDueReminders = lock.withPermit(
    Effect.gen(function* () {
      const nowMs = yield* Clock.currentTimeMillis;
      const now = new Date(nowMs).toISOString();
      yield* store.pruneDone(new Date(nowMs - RELAY_DONE_RETENTION_MS).toISOString());
      const due = dueReminders(yield* store.list, nowMs);
      if (due.length === 0) return;
      for (const item of due) yield* store.put({ ...item, firedAt: now });
      yield* Ref.update(fired, (ids) => [...ids, ...due.map((item) => item.id)].slice(-FIRED_RING));
      yield* notifyChanged;
    }),
  );

  yield* scheduler.register("relay-reminders", deliverDueReminders);

  return RelayNotebookService.of({ snapshot, subscribe, apply });
});

/** Needs the SQL client and the shared due-work scheduler. */
export const layer = Layer.effect(RelayNotebookService, make).pipe(Layer.provide(layerStore));

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import type { RelayOp } from "@tabs/contracts";
import * as NodeSqliteClient from "@tabs/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import { runMigrations } from "../persistence/Migrations.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import { RelayNotebookService, layer as serviceLayer } from "./RelayNotebookService.ts";

const USER = { author: "user", defaultProjectId: null, threadId: null } as const;
const minutes = (offset: number) => new Date(Date.now() + offset * 60_000).toISOString();

const makeHarness = () => {
  let due: Effect.Effect<void> = Effect.void;
  const scheduler = Layer.succeed(Scheduler.Scheduler, {
    register: (_name: string, run: Effect.Effect<void>) =>
      Effect.sync(() => {
        due = run;
      }),
  } as any);
  const layer = serviceLayer.pipe(
    Layer.provide(scheduler),
    Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })),
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "tabs-relay-" })),
    Layer.provideMerge(NodeServices.layer),
  );
  return { layer, deliver: () => due };
};

const setup = Effect.gen(function* () {
  yield* runMigrations();
  return yield* RelayNotebookService;
});

const create = (extra: Record<string, unknown> = {}): RelayOp =>
  ({ op: "create", kind: "todo", title: "Write notes", ...extra }) as RelayOp;

it.live("creates items as the writer and lists them", () => {
  const h = makeHarness();
  return Effect.gen(function* () {
    const relay = yield* setup;
    const [applied] = yield* relay.apply([create()], { ...USER, defaultProjectId: null });
    assert.equal(applied!.op, "created");
    assert.equal(applied!.previous, null);
    assert.equal(applied!.item.author, "user");
    assert.equal(applied!.item.status, "open");
    const snapshot = yield* relay.snapshot;
    assert.deepEqual(
      snapshot.items.map((item) => item.title),
      ["Write notes"],
    );
  }).pipe(Effect.provide(h.layer));
});

it.live("upserts on externalKey within a project instead of duplicating", () => {
  const h = makeHarness();
  return Effect.gen(function* () {
    const relay = yield* setup;
    const first = yield* relay.apply([create({ externalKey: "k1" })], USER);
    const second = yield* relay.apply([create({ externalKey: "k1", title: "Renamed" })], USER);
    assert.equal(second[0]!.op, "updated");
    assert.equal(second[0]!.item.id, first[0]!.item.id);
    assert.equal(second[0]!.item.title, "Renamed");
    assert.equal((yield* relay.snapshot).items.length, 1);
  }).pipe(Effect.provide(h.layer));
});

it.live("updating the due time re-arms a delivered reminder", () => {
  const h = makeHarness();
  return Effect.gen(function* () {
    const relay = yield* setup;
    const [made] = yield* relay.apply(
      [create({ kind: "reminder", title: "Stand up", dueAt: minutes(-5) })],
      USER,
    );
    yield* h.deliver();
    const fired = (yield* relay.snapshot).items[0]!;
    assert.notEqual(fired.firedAt, null);
    const [moved] = yield* relay.apply(
      [{ op: "update", id: made!.item.id, dueAt: minutes(60) } as RelayOp],
      USER,
    );
    assert.equal(moved!.item.firedAt, null);
    yield* h.deliver();
    assert.equal((yield* relay.snapshot).items[0]!.firedAt, null);
  }).pipe(Effect.provide(h.layer));
});

it.live("deletes and restores an item exactly as it was", () => {
  const h = makeHarness();
  return Effect.gen(function* () {
    const relay = yield* setup;
    const [made] = yield* relay.apply([create()], USER);
    const [deleted] = yield* relay.apply([{ op: "delete", id: made!.item.id }], USER);
    assert.equal(deleted!.op, "deleted");
    assert.equal((yield* relay.snapshot).items.length, 0);
    const [restored] = yield* relay.apply([{ op: "restore", item: deleted!.previous! }], USER);
    assert.equal(restored!.op, "restored");
    assert.deepEqual((yield* relay.snapshot).items[0], made!.item);
    const missing = yield* relay
      .apply([{ op: "delete", id: "relay_nope" as never }], USER)
      .pipe(Effect.flip);
    assert.include(missing.message, "No Relay item");
  }).pipe(Effect.provide(h.layer));
});

it.live("delivers due reminders once and lists them in fired", () => {
  const h = makeHarness();
  return Effect.gen(function* () {
    const relay = yield* setup;
    const [due] = yield* relay.apply(
      [
        create({ kind: "reminder", title: "Due", dueAt: minutes(-1) }),
        create({ kind: "reminder", title: "Later", dueAt: minutes(60) }),
      ],
      USER,
    );
    yield* h.deliver();
    yield* h.deliver();
    const snapshot = yield* relay.snapshot;
    assert.deepEqual(snapshot.fired, [due!.item.id]);
    const byTitle = new Map(snapshot.items.map((item) => [item.title, item]));
    assert.notEqual(byTitle.get("Due")!.firedAt, null);
    assert.equal(byTitle.get("Later")!.firedAt, null);
  }).pipe(Effect.provide(h.layer));
});

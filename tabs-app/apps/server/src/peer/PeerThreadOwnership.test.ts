import { AuthSessionId, ThreadId } from "@tabs/contracts";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { layerMemory } from "../persistence/Sqlite.ts";
import { layer, PeerThreadOwnership } from "./PeerThreadOwnership.ts";

const owner = AuthSessionId.makeUnsafe("peer-owner");
const reader = AuthSessionId.makeUnsafe("peer-reader");
const stranger = AuthSessionId.makeUnsafe("peer-stranger");
const threadId = ThreadId.makeUnsafe("peer-thread");

it.effect("shares reads without granting another peer ownership", () =>
  Effect.gen(function* () {
    const ownership = yield* PeerThreadOwnership;
    yield* ownership.grant(owner, threadId);
    yield* ownership.grant(owner, threadId);
    yield* ownership.share(reader, threadId, true);
    yield* ownership.share(reader, threadId, true);

    expect(yield* ownership.allows(owner, threadId)).toBe(true);
    expect(yield* ownership.allows(reader, threadId)).toBe(false);
    expect(yield* ownership.canRead(reader, threadId)).toBe(true);
    expect(yield* ownership.canRead(stranger, threadId)).toBe(false);
    expect(yield* ownership.list(reader)).toEqual([threadId]);
    expect(yield* ownership.list(stranger)).toEqual([]);

    const refused = yield* Effect.result(ownership.grant(reader, threadId));
    expect(refused).toMatchObject({ _tag: "Failure", failure: { reason: "owned" } });
    yield* ownership.share(reader, threadId, false);
    expect(yield* ownership.canRead(reader, threadId)).toBe(false);
    expect(yield* ownership.canRead(owner, threadId)).toBe(true);
    expect(yield* ownership.canRead(owner, threadId, true)).toBe(false);
    expect(yield* ownership.list(owner, true)).toEqual([]);
    yield* ownership.share(owner, threadId, true);
    expect(yield* ownership.canRead(owner, threadId, true)).toBe(true);
    expect(yield* ownership.list(owner, true)).toEqual([threadId]);
    yield* ownership.share(owner, threadId, false);
    expect(yield* ownership.canRead(owner, threadId, true)).toBe(false);
    expect(yield* ownership.canRead(owner, threadId)).toBe(true);
  }).pipe(Effect.provide(layer.pipe(Layer.provide(layerMemory)))),
);

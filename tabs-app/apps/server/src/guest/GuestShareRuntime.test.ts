import { describe, expect, it } from "vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { GuestShareRuntime, guestShareRuntimeLayer } from "./GuestShareRuntime.ts";
import { layer as guestShareSessionStoreLayer } from "./GuestShareSessionStore.ts";
import { GuestShareSessionStore } from "./GuestShareSessionStore.ts";

const expectedEnvironmentId = "environment:guest-runtime-test";
const expectedTunnelId = "tunnel:guest-runtime-test";
const binding = {
  environmentId: expectedEnvironmentId,
  tunnelId: expectedTunnelId,
  hostname: "share.example.test",
  connected: true,
};
const testLayer = Layer.provide(
  guestShareRuntimeLayer,
  Layer.provide(guestShareSessionStoreLayer, SqlitePersistence.layerMemory),
);

describe("guest share runtime", () => {
  it("fails closed without an authoritative live connector binding", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const runtime = yield* GuestShareRuntime;
        return yield* Effect.exit(
          runtime.create({ expectedEnvironmentId, expectedTunnelId, binding: null }),
        );
      }).pipe(Effect.provide(testLayer)),
    );
    expect(Exit.isFailure(result)).toBe(true);
  });

  it("binds one browser, enforces expiry, and revokes the session", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const runtime = yield* GuestShareRuntime;
        const created = yield* runtime.create({ expectedEnvironmentId, expectedTunnelId, binding });
        expect(created.origin).toBe("https://share.example.test");
        const now = Date.parse(created.expiresAt) - 1;
        expect(yield* runtime.bindBrowser(created.shareId, "browser-one", now)).toBe(true);
        expect(yield* runtime.bindBrowser(created.shareId, "browser-two", now)).toBe(false);
        expect(yield* runtime.check(created.shareId, "browser-one", now)).toBe(true);
        expect(yield* runtime.check(created.shareId, "browser-one", now + 2)).toBe(false);
        yield* runtime.revoke(created.shareId, now);
        expect(yield* runtime.check(created.shareId, "browser-one", now)).toBe(false);
      }).pipe(Effect.provide(testLayer)),
    );
  });

  it("does not infer the guest host from an arbitrary incoming hostname", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const runtime = yield* GuestShareRuntime;
        const result = yield* Effect.exit(
          runtime.create({
            expectedEnvironmentId,
            expectedTunnelId,
            binding: { ...binding, connected: false },
          }),
        );
        expect(result._tag).toBe("Failure");
      }).pipe(Effect.provide(testLayer)),
    );
  });

  it("removes expired session rows in a bounded cleanup batch", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* GuestShareSessionStore;
        for (let index = 0; index < 103; index += 1) yield* store.create(`expired-${index}`, 10);
        yield* store.create("still-live", 20);
        yield* store.cleanupExpired(10, 7);
        expect(yield* store.get("expired-0")).toBeNull();
        expect(yield* store.get("still-live")).not.toBeNull();
        yield* store.cleanupExpired(10);
        expect(yield* store.get("expired-102")).toBeNull();
      }).pipe(
        Effect.provide(Layer.provide(guestShareSessionStoreLayer, SqlitePersistence.layerMemory)),
      ),
    );
  });
});

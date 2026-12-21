// Native provider release caching adapted from T3 Code. Copyright (c) 2026 T3 Tools Inc. MIT license.
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";

/**
 * One channel of one provider instance. Never answer a forced check with a
 * cached release, even if an older lookup is already in flight. Do not retain
 * an obsolete offer after a failure or cache a cancelled request.
 */
export const makeReleaseLookup = Effect.fn("makeReleaseLookup")(function* (
  fetch: Effect.Effect<string | null>,
) {
  const gate = yield* Semaphore.make(1);
  let cached: { version: string | null; until: number } | undefined;
  return (fresh = false) =>
    gate.withPermits(1)(
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        if (!fresh && cached && now < cached.until) return cached.version;
        cached = undefined;
        const version = yield* fetch.pipe(
          Effect.timeoutOrElse({ duration: "5 seconds", orElse: () => Effect.succeed(null) }),
        );
        cached = {
          version,
          until: (yield* Clock.currentTimeMillis) + (version ? 60 * 60_000 : 60_000),
        };
        return version;
      }),
    );
});

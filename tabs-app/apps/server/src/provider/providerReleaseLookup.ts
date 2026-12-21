// Native provider release caching adapted from T3 Code. Copyright (c) 2026 T3 Tools Inc. MIT license.
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";

type Channel = {
  readonly gate: Semaphore.Semaphore;
  cached?: { version: string | null; until: number } | undefined;
};
// Bound shared state and keep only opaque identifiers, timestamps and version strings.
const channels = new Map<string, Channel>();

/**
 * One channel of one provider instance. Never answer a forced check with a
 * cached release, even if an older lookup is already in flight. Do not retain
 * an obsolete offer after a failure or cache a cancelled request.
 */
export const makeReleaseLookup = Effect.fn("makeReleaseLookup")(function* <R>(
  fetch: Effect.Effect<string | null, never, R>,
  installation?: string,
) {
  let shared = installation ? channels.get(installation) : undefined;
  if (!shared) {
    shared = { gate: yield* Semaphore.make(1) };
    if (installation) {
      if (channels.size >= 256) channels.delete(channels.keys().next().value!);
      channels.set(installation, shared);
    }
  }
  const channel = shared;
  return (fresh = false) =>
    channel.gate.withPermits(1)(
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        if (!fresh && channel.cached && now < channel.cached.until) return channel.cached.version;
        channel.cached = undefined;
        const version = yield* fetch.pipe(
          Effect.timeoutOrElse({ duration: "5 seconds", orElse: () => Effect.succeed(null) }),
        );
        channel.cached = {
          version,
          until: (yield* Clock.currentTimeMillis) + (version ? 60 * 60_000 : 60_000),
        };
        return version;
      }),
    );
});

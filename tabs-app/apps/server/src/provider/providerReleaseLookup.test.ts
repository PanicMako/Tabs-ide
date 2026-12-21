// Native update cases adapted from T3 Code. Copyright (c) 2026 T3 Tools Inc. MIT license.
import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import { makeReleaseLookup } from "./providerReleaseLookup.ts";

it.effect(
  "shares passive lookups, expires a positive result after one hour and retries misses in one minute",
  () =>
    Effect.gen(function* () {
      let calls = 0;
      let version: string | null = "1.0.0";
      const read = yield* makeReleaseLookup(
        Effect.sync(() => {
          calls += 1;
          return version;
        }),
      );
      expect(yield* Effect.all([read(), read(), read()], { concurrency: "unbounded" })).toEqual([
        "1.0.0",
        "1.0.0",
        "1.0.0",
      ]);
      expect(calls).toBe(1);
      version = "1.1.0";
      yield* TestClock.adjust("59 minutes");
      expect(yield* read()).toBe("1.0.0");
      yield* TestClock.adjust("1 minute");
      expect(yield* read()).toBe("1.1.0");
      version = null;
      expect(yield* read(true)).toBeNull();
      version = "1.2.0";
      yield* TestClock.adjust("59 seconds");
      expect(yield* read()).toBeNull();
      yield* TestClock.adjust("1 second");
      expect(yield* read()).toBe("1.2.0");
      expect(calls).toBe(4);
    }),
);

it.effect("forces an independent recheck across a slow or interrupted passive request", () =>
  Effect.gen(function* () {
    const entered = yield* Deferred.make<void>();
    let calls = 0;
    const read = yield* makeReleaseLookup(
      Effect.suspend(() =>
        ++calls % 2
          ? Deferred.succeed(entered, undefined).pipe(Effect.andThen(Effect.never))
          : Effect.succeed("1.0.0"),
      ),
    );
    const passive = yield* Effect.forkChild(read());
    yield* Deferred.await(entered);
    const fresh = yield* Effect.forkChild(read(true));
    yield* TestClock.adjust("5 seconds");
    expect(yield* Fiber.join(passive)).toBeNull();
    expect(yield* Fiber.join(fresh)).toBe("1.0.0");
    const blocked = yield* Effect.forkChild(read(true), { startImmediately: true });
    yield* Effect.yieldNow;
    yield* Fiber.interrupt(blocked);
    expect(yield* read()).toBe("1.0.0");
    expect(calls).toBe(4);
  }),
);

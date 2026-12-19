import * as Effect from "effect/Effect";
import { ComputerUseError } from "./ComputerUseError.ts";
import type { RuntimeSnapshot } from "./runtimeResponse.ts";
import { evaluateWaitCondition, type WaitCondition } from "./treeQuery.ts";
import { sameWindowLayout } from "./verification.ts";

const POLL_MS = 350;

function withdrawn(signal: AbortSignal) {
  return Effect.callback<never, ComputerUseError>((resume) => {
    const cancel = () =>
      resume(
        Effect.fail(
          new ComputerUseError({
            code: "user_turn",
            message:
              "Window control changed. Observe the window again after the user returns control.",
          }),
        ),
      );
    if (signal.aborted) return cancel();
    signal.addEventListener("abort", cancel, { once: true });
    return Effect.sync(() => signal.removeEventListener("abort", cancel));
  });
}

/** Each sample releases the desktop gate and its private capture before waiting again. */
export function observeImageChange<A>(
  sample: Effect.Effect<A | undefined, ComputerUseError>,
  timeoutMs: number,
  signal: AbortSignal,
) {
  const poll = Effect.gen(function* () {
    while (true) {
      const result = yield* sample;
      if (result !== undefined) return result;
      yield* Effect.sleep(POLL_MS);
    }
  }).pipe(
    Effect.timeoutOrElse({
      duration: timeoutMs,
      orElse: () =>
        Effect.fail(
          new ComputerUseError({
            code: "wait_timeout",
            message: `No visual change was confirmed within ${timeoutMs} ms. Do not repeat input. Inspect a fresh snapshot with includeImage=true or the same region.`,
          }),
        ),
    }),
  );
  return Effect.raceFirst(poll, withdrawn(signal));
}

type Evidence = {
  readonly snapshot: RuntimeSnapshot;
  readonly matched: NonNullable<ReturnType<typeof evaluateWaitCondition>>;
};

function duplicateReferences(snapshot: RuntimeSnapshot) {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const token of snapshot.elements ?? []) {
    if (!token) continue;
    if (seen.has(token)) duplicates.add(token);
    seen.add(token);
  }
  return duplicates;
}

// A spinner or notification can insert a row before a result. Compare the
// displayed controls in tree order, ignoring a new index only when a unique
// native reference (including its containing group) survived both reads.
function sameEvidence(before: Evidence, after: Evidence) {
  if (
    !sameWindowLayout(before.snapshot, after.snapshot) ||
    before.matched.matches.length !== after.matched.matches.length ||
    before.matched.indexes.size !== after.matched.indexes.size
  )
    return false;
  const earlier = [...before.matched.indexes].sort((a, b) => a - b);
  const later = [...after.matched.indexes].sort((a, b) => a - b);
  let oldDuplicates: Set<string> | undefined;
  let newDuplicates: Set<string> | undefined;
  return before.matched.matches.every((line, i) => {
    const from = earlier[i]!;
    const to = later[i]!;
    const reference = before.snapshot.elements?.[from - 1];
    if (reference !== after.snapshot.elements?.[to - 1]) return false;
    const current = after.matched.matches[i]!;
    if (from === to) return line === current;
    if (!reference || before.snapshot.truncated || after.snapshot.truncated) return false;
    oldDuplicates ??= duplicateReferences(before.snapshot);
    newDuplicates ??= duplicateReferences(after.snapshot);
    if (oldDuplicates.has(reference) || newDuplicates.has(reference)) return false;
    return line.replace(/^(\t*)\d+ /u, "$1") === current.replace(/^(\t*)\d+ /u, "$1");
  });
}

/** Count gate contention and the native read itself against the deadline. Never retry input. */
export function observeUntil(
  read: (
    previous?: RuntimeSnapshot,
  ) => Effect.Effect<RuntimeSnapshot | undefined, ComputerUseError>,
  condition: WaitCondition,
  timeoutMs: number,
  signal: AbortSignal | undefined,
  initial?: RuntimeSnapshot,
) {
  return Effect.suspend(() => {
    let latest = initial;
    const poll = Effect.gen(function* () {
      let current = initial;
      let candidate: Evidence | undefined;
      while (true) {
        if (current) {
          const matched = evaluateWaitCondition(current.treeText, condition, {
            title: current.window.title,
            truncated: current.truncated,
          });
          const evidence = matched ? { snapshot: current, matched } : undefined;
          if (evidence && (!condition.stable || (candidate && sameEvidence(candidate, evidence))))
            return evidence;
          candidate = evidence;
        } else candidate = undefined;
        if (current || latest) yield* Effect.sleep(POLL_MS);
        current = yield* read(latest).pipe(
          // A standalone wait can outlast a transient missing window. After input,
          // stop immediately on lost readback so the result stays uncertain.
          Effect.catchIf(
            (error) =>
              !initial && (error.code === "app_not_found" || error.code === "window_not_found"),
            () => Effect.succeed(undefined),
          ),
        );
        if (current) latest = current;
        else if (!latest) yield* Effect.sleep(POLL_MS);
      }
    }).pipe(
      Effect.timeoutOrElse({
        duration: timeoutMs,
        orElse: () => Effect.succeed({ snapshot: latest, matched: null }),
      }),
    );
    return signal ? Effect.raceFirst(poll, withdrawn(signal)) : poll;
  });
}

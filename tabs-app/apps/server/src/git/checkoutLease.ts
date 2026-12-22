// Adapted under MIT. Copyright (c) 2026 T3 Tools Inc.
import * as fs from "node:fs/promises";
import * as path from "node:path";

import type { GitCommandError } from "@tabs/contracts";
import { isNetworkPath, normalizeProjectPathForComparison } from "@tabs/shared/path";
import * as Effect from "effect/Effect";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";

import type * as GitWorkflowService from "./GitWorkflowService.ts";

export type CheckoutGit = Pick<GitWorkflowService.GitWorkflowService["Service"], "headPath">;
type Lease = { readonly semaphore: Semaphore.Semaphore; users: number };
const leases = new Map<string, Lease>();

// A missing worktree has no HEAD yet. Resolve the nearest existing ancestor
// so its path still locks out a second startup through a symlinked parent.
async function physicalPath(target: string) {
  let current = path.resolve(target);
  const suffix: string[] = [];
  while (!isNetworkPath(current)) {
    try {
      const root = await fs.realpath(current);
      return path.join(root, ...suffix.reverse());
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== "ENOENT") break;
      const parent = path.dirname(current);
      if (parent === current) break;
      suffix.push(path.basename(current));
      current = parent;
    }
  }
  return path.resolve(target);
}

const canonicalKey = (target: string) =>
  Effect.promise(async () => {
    if (isNetworkPath(target))
      return normalizeProjectPathForComparison(target.replaceAll("/", "\\"));
    const resolved = await physicalPath(target);
    return process.platform === "win32" ? resolved.toLowerCase() : resolved;
  });

const checkoutKeys = (root: string, git: CheckoutGit) =>
  Effect.gen(function* () {
    const folder = yield* canonicalKey(root);
    if (isNetworkPath(root) || !git.headPath) return [folder];
    // Nested projects have the same HEAD. Sibling worktrees share a Git
    // directory, but have distinct HEADs and can be switched independently.
    const head = yield* git.headPath(root);
    return head ? [folder, yield* canonicalKey(head)] : [folder];
  });

function acquireKey(key: string) {
  return Effect.gen(function* () {
    const lease = yield* Effect.acquireRelease(
      Effect.sync(() => {
        const entry = leases.get(key) ?? { semaphore: Semaphore.makeUnsafe(1), users: 0 };
        entry.users++;
        leases.set(key, entry);
        return entry;
      }),
      (entry) =>
        Effect.sync(() => {
          if (--entry.users === 0) leases.delete(key);
        }),
    );
    yield* Effect.acquireRelease(lease.semaphore.take(1), () => lease.semaphore.release(1), {
      interruptible: true,
    });
  });
}

// Use one stable order for overlapping sets of project folders. A scoped
// acquisition also releases earlier keys if the caller is interrupted.
export function acquireTurnCheckoutLeases(
  roots: ReadonlyArray<string>,
  git: CheckoutGit,
): Effect.Effect<void, never, Scope.Scope> {
  return Effect.gen(function* () {
    const groups = yield* Effect.forEach([...new Set(roots)], (root) => checkoutKeys(root, git), {
      concurrency: 4,
    });
    for (const key of [...new Set(groups.flat())].sort()) yield* acquireKey(key);
  });
}

export type WithIdleCheckout = <A, E>(
  cwd: string,
  checkout: Effect.Effect<A, E>,
) => Effect.Effect<A, E | GitCommandError>;

export function withTurnCheckoutLeases<A, E, R>(
  roots: ReadonlyArray<string>,
  git: CheckoutGit,
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> {
  return Effect.scopedWith((scope) =>
    acquireTurnCheckoutLeases(roots, git).pipe(
      Effect.provideService(Scope.Scope, scope),
      Effect.andThen(effect),
    ),
  );
}

export function guardCheckout(
  git: CheckoutGit,
  check: (cwd: string) => Effect.Effect<void, GitCommandError>,
): WithIdleCheckout {
  return (cwd, checkout) =>
    withTurnCheckoutLeases(
      [cwd],
      git,
      Effect.suspend(() => check(cwd)).pipe(Effect.andThen(checkout)),
    );
}

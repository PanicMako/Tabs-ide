import * as path from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { GitCommandError } from "@tabs/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Scope from "effect/Scope";
import * as Exit from "effect/Exit";

import {
  acquireTurnCheckoutLeases,
  guardCheckout,
  withTurnCheckoutLeases,
  type CheckoutGit,
} from "./checkoutLease.ts";

const git: CheckoutGit = {
  headPath: (root) =>
    Effect.succeed(
      root.includes("absent")
        ? null
        : root.endsWith("linked")
          ? "/fixture/.git/worktrees/linked/HEAD"
          : "/fixture/.git/HEAD",
    ),
};

describe("checkout leases", () => {
  it.effect(
    "reads activity after startup releases the same HEAD and leaves a linked worktree free",
    () =>
      Effect.gen(function* () {
        const scope = yield* Scope.make();
        yield* acquireTurnCheckoutLeases(["/fixture", "/fixture/subdir", "/fixture"], git).pipe(
          Effect.provideService(Scope.Scope, scope),
        );
        let active = false;
        const seen: string[] = [];
        const guard = guardCheckout(git, (cwd) => {
          seen.push(cwd);
          return active
            ? Effect.fail(
                new GitCommandError({
                  operation: "switch",
                  command: "git checkout",
                  cwd,
                  detail: "busy",
                }),
              )
            : Effect.void;
        });
        const waiting = yield* guard("/fixture/other", Effect.succeed("switched")).pipe(
          Effect.result,
          Effect.forkChild,
        );
        yield* guard("/fixture/linked", Effect.void);
        expect(seen).toEqual(["/fixture/linked"]);
        active = true;
        yield* Scope.close(scope, Exit.void);
        const result = yield* Fiber.join(waiting);
        expect(result).toMatchObject({ _tag: "Failure", failure: { detail: "busy" } });
        expect(seen).toEqual(["/fixture/linked", "/fixture/other"]);
        active = false;
        expect(yield* guard("/fixture", Effect.succeed("idle"))).toBe("idle");
      }),
  );

  it.effect("waits for a branch mutation before starting a provider in the same checkout", () =>
    Effect.gen(function* () {
      const entered = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const events: string[] = [];
      const checkout = yield* guardCheckout(git, () => Effect.void)(
        "/fixture",
        Effect.gen(function* () {
          yield* Deferred.succeed(entered, undefined);
          yield* Deferred.await(release);
          events.push("switched");
        }),
      ).pipe(Effect.forkChild);
      yield* Deferred.await(entered);
      const start = yield* withTurnCheckoutLeases(
        ["/fixture/child"],
        git,
        Effect.sync(() => events.push("started")),
      ).pipe(Effect.forkChild);
      yield* withTurnCheckoutLeases(
        ["/fixture/linked"],
        git,
        Effect.sync(() => events.push("linked")),
      );
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(checkout);
      yield* Fiber.join(start);
      expect(events).toEqual(["linked", "switched", "started"]);
    }),
  );

  it.effect(
    "recovers all previously acquired leases on interruption and respects UNC aliases",
    () =>
      Effect.gen(function* () {
        const localOnly: CheckoutGit = {
          headPath: () => Effect.die("Must not probe a network path"),
        };
        const last = "//HOST/share/z";
        const first = "//host/share/a";
        const scope = yield* Scope.make();
        yield* acquireTurnCheckoutLeases([last], localOnly).pipe(
          Effect.provideService(Scope.Scope, scope),
        );
        let ran = false;
        const waiting = yield* withTurnCheckoutLeases(
          [String.raw`\\host\share\z`, first],
          localOnly,
          Effect.sync(() => {
            ran = true;
          }),
        ).pipe(Effect.forkChild);
        // Let the pending fiber finish resolving both keys before cancellation.
        yield* Effect.promise(() => new Promise<void>((resolve) => setImmediate(resolve)));
        yield* Fiber.interrupt(waiting);
        expect(ran).toBe(false);
        yield* withTurnCheckoutLeases([first], localOnly, Effect.void);
        yield* Scope.close(scope, Exit.void);
        yield* withTurnCheckoutLeases([first, last], localOnly, Effect.void);
      }),
  );

  it.effect("serializes concurrent recovery through a symlinked ancestor before HEAD exists", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const tmp = yield* fs.makeTempDirectoryScoped();
      const folder = path.join(tmp, "repo");
      const alias = path.join(tmp, "alias");
      yield* fs.makeDirectory(folder);
      yield* fs.symlink(folder, alias);
      let inProgress = 0;
      const recover = (root: string) =>
        withTurnCheckoutLeases(
          [path.join(root, "absent", "checkout")],
          git,
          Effect.gen(function* () {
            expect(++inProgress).toBe(1);
            yield* Effect.promise(() => new Promise<void>((resolve) => setImmediate(resolve)));
            inProgress--;
          }),
        );
      yield* Effect.all(
        Array.from({ length: 12 }, (_, i) => recover(i % 2 === 0 ? folder : alias)),
        { concurrency: "unbounded" },
      );
      expect(inProgress).toBe(0);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

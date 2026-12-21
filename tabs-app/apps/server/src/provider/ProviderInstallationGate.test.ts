// Installation gate regressions adapted under MIT. Copyright (c) 2026 T3 Tools Inc.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Scope from "effect/Scope";
import * as TestClock from "effect/testing/TestClock";
import { ProviderDriverKind, ProviderInstanceId } from "@tabs/contracts";
import {
  makeManualOnlyProviderMaintenanceCapabilities,
  makeProviderMaintenanceCapabilities,
} from "./providerMaintenance.ts";
import { fileInstallingMarker } from "./providerMaintenanceCommandCoordinator.ts";

import * as Gate from "./ProviderInstallationGate.ts";

const a = ProviderInstanceId.make("a");
const b = ProviderInstanceId.make("b");

describe("ProviderInstallationGate", () => {
  it.effect("lets work of one instance run side by side", () =>
    Effect.gen(function* () {
      const gate = yield* Gate.ProviderInstallationGate;
      const release = yield* Deferred.make<void>();
      const first = yield* gate.execute(a, Deferred.await(release)).pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      const second = yield* gate.execute(a, Effect.succeed("done"));
      assert.equal(second, "done");
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(first);
    }).pipe(Effect.provide(Gate.layer)),
  );

  it.effect("makes an update wait for running work and holds back new work", () =>
    Effect.gen(function* () {
      const gate = yield* Gate.ProviderInstallationGate;
      const order: Array<string> = [];
      const release = yield* Deferred.make<void>();
      const running = yield* gate
        .execute(
          a,
          Deferred.await(release).pipe(
            Effect.tap(() => Effect.sync(() => order.push("work-done"))),
          ),
        )
        .pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      const update = yield* gate
        .update(
          [a],
          Effect.sync(() => order.push("update")),
        )
        .pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      const later = yield* gate
        .execute(
          a,
          Effect.sync(() => order.push("later")),
        )
        .pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      assert.deepEqual(order, []);
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.joinAll([running, update, later]);
      assert.deepEqual(order, ["work-done", "update", "later"]);
    }).pipe(Effect.provide(Gate.layer)),
  );

  it.effect("does not block other instances during an update", () =>
    Effect.gen(function* () {
      const gate = yield* Gate.ProviderInstallationGate;
      const release = yield* Deferred.make<void>();
      const update = yield* gate.update([a], Deferred.await(release)).pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      assert.equal(yield* gate.execute(b, Effect.succeed(1)), 1);
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(update);
    }).pipe(Effect.provide(Gate.layer)),
  );

  it.effect("runs unguarded when no gate is provided", () =>
    Effect.gen(function* () {
      assert.equal(yield* Gate.executeWhenGated(a, Effect.succeed(7)), 7);
      assert.equal(yield* Gate.updateWhenGated([a], Effect.succeed(8)), 8);
    }),
  );
});

const INSTANCE_ID = ProviderInstanceId.make("codex");
const MISSING_CLI_ID = ProviderInstanceId.make("codexMissing");
const OTHER_BUN_ID = ProviderInstanceId.make("codexOtherBun");
const UNRELATED_ID = ProviderInstanceId.make("claudeAgent");
const NO_UPDATER_ID = ProviderInstanceId.make("codexNoUpdater");
const PI = ProviderDriverKind.make("pi");
const PI_PACKAGE = "@earendil-works/pi-coding-agent";

const bunInstall = (commandPath: string) => ({
  ...makeProviderMaintenanceCapabilities({
    provider: PI,
    packageName: PI_PACKAGE,
    updateExecutable: "bun",
    updateArgs: ["i", "-g", `${PI_PACKAGE}@latest`],
    updateLockKey: "bun-global",
  }),
  commandPath,
});

it.effect("waits while another server on the machine replaces the installation it launches", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    // The lock files another server process would see.
    const marker = fileInstallingMarker(
      yield* fileSystem.makeTempDirectoryScoped({ prefix: "tabs-installing-" }),
    );
    const otherServer = Gate.make(marker);
    const thisServer = Gate.make(marker);
    const installation = Gate.installingIdentity(bunInstall("/opt/a/.bun/bin/pi"));
    const launched = new Map([
      [INSTANCE_ID, Gate.launchedInstallation(bunInstall("/opt/a/.bun/bin/pi"))],
      // Its CLI moved aside mid-install, so a version probe fails and names no package.
      [
        MISSING_CLI_ID,
        Gate.launchedInstallation(
          makeManualOnlyProviderMaintenanceCapabilities({ provider: PI, packageName: null }),
        ),
      ],
      [OTHER_BUN_ID, Gate.launchedInstallation(bunInstall("/opt/b/.bun/bin/pi"))],
      // This server's PATH lacks bun, so it cannot update the same command itself.
      [
        NO_UPDATER_ID,
        Gate.launchedInstallation({
          ...makeManualOnlyProviderMaintenanceCapabilities({
            provider: PI,
            packageName: PI_PACKAGE,
          }),
          commandPath: "/opt/a/.bun/bin/pi",
        }),
      ],
    ]);
    yield* thisServer.setInstallationResolver((instanceId) =>
      Effect.succeed(launched.get(instanceId) ?? null),
    );
    const installing = yield* Deferred.make<void>();
    const finishInstall = yield* Deferred.make<void>();
    const log: Array<string> = [];

    const update = yield* otherServer
      .update(
        [INSTANCE_ID],
        Deferred.succeed(installing, undefined).pipe(
          Effect.andThen(Deferred.await(finishInstall)),
          Effect.andThen(Effect.sync(() => log.push("install finished"))),
        ),
        installation,
      )
      .pipe(Effect.forkScoped({ startImmediately: true }));
    yield* Deferred.await(installing);
    const launch = (instanceId: ProviderInstanceId) =>
      thisServer
        .execute(
          instanceId,
          Effect.sync(() => log.push(instanceId)),
        )
        .pipe(Effect.forkScoped({ startImmediately: true }));
    const waiting = yield* Effect.forEach([INSTANCE_ID, MISSING_CLI_ID, NO_UPDATER_ID], launch);
    const unaffected = yield* Effect.forEach([OTHER_BUN_ID, UNRELATED_ID], launch);
    yield* Fiber.joinAll(unaffected);
    yield* TestClock.adjust("1 second");
    assert.sameMembers(log, [OTHER_BUN_ID, UNRELATED_ID]);

    yield* Deferred.succeed(finishInstall, undefined);
    yield* Fiber.join(update);
    yield* TestClock.adjust("1 second");
    yield* Fiber.joinAll(waiting);
    assert.strictEqual(log[2], "install finished");
    assert.sameMembers(log.slice(3), [INSTANCE_ID, MISSING_CLI_ID, NO_UPDATER_ID]);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("releases the gate on drain timeout and never times out a started install", () =>
  Effect.gen(function* () {
    const gate = yield* Gate.ProviderInstallationGate;
    const sessionScope = yield* Scope.make();
    const requestIdleRelease = yield* Deferred.make<void>();
    const sessionClosed = yield* Deferred.make<void>();
    yield* gate.execute(INSTANCE_ID, Effect.void, {
      scope: sessionScope,
      requestIdleRelease,
      closed: sessionClosed,
    });

    const timedOut = yield* gate
      .update([INSTANCE_ID], Effect.succeed("ran"), null, {
        drainTimeout: "5 seconds",
        onTimeout: Effect.succeed("timed-out"),
      })
      .pipe(Effect.forkScoped({ startImmediately: true }));
    const queued = yield* gate
      .execute(INSTANCE_ID, Effect.succeed("later"))
      .pipe(Effect.forkScoped({ startImmediately: true }));
    yield* TestClock.adjust("5 seconds");
    assert.strictEqual(yield* Fiber.join(timedOut), "timed-out");
    assert.strictEqual(yield* Fiber.join(queued), "later");

    yield* Scope.close(sessionScope, yield* Effect.exit(Effect.void));
    yield* Deferred.succeed(sessionClosed, undefined);
    const install = yield* gate
      .update([INSTANCE_ID], Effect.sleep("1 minute").pipe(Effect.as("installed")), null, {
        drainTimeout: "5 seconds",
        onTimeout: Effect.succeed("timed-out"),
      })
      .pipe(Effect.forkScoped({ startImmediately: true }));
    yield* TestClock.adjust("1 minute");
    assert.strictEqual(yield* Fiber.join(install), "installed");
  }).pipe(Effect.provide(Gate.layer)),
);

it.effect("returns all permits when a multi-instance drain times out during a launch", () =>
  Effect.gen(function* () {
    const release = yield* Deferred.make<void>();
    const launch = yield* Gate.executeWhenGated(b, Deferred.await(release)).pipe(
      Effect.forkScoped({ startImmediately: true }),
    );
    const update = yield* Gate.updateWhenGated([b, a, b], Effect.succeed("ran"), null, {
      drainTimeout: "5 seconds",
      onTimeout: Gate.executeWhenGated(a, Effect.succeed("skipped")),
    }).pipe(Effect.forkScoped({ startImmediately: true }));
    yield* TestClock.adjust("5 seconds");
    assert.strictEqual(yield* Fiber.join(update), "skipped");
    assert.strictEqual(yield* Gate.executeWhenGated(a, Effect.succeed("ready")), "ready");
    yield* Deferred.succeed(release, undefined);
    yield* Fiber.join(launch);
    assert.strictEqual(yield* Gate.updateWhenGated([b, a], Effect.succeed("ran")), "ran");
  }).pipe(Effect.provide(Gate.layer)),
);

it.effect("signals every session before waiting and waits for all their finalizers", () =>
  Effect.gen(function* () {
    const first = yield* Gate.makeRunningSession(yield* Scope.make());
    const second = yield* Gate.makeRunningSession(yield* Scope.make());
    const other = yield* Gate.makeRunningSession(yield* Scope.make());
    yield* Gate.executeWhenGated(a, Effect.void, first);
    yield* Gate.executeWhenGated(a, Effect.void, second);
    yield* Gate.executeWhenGated(b, Effect.void, other);
    const started = yield* Deferred.make<void>();
    const update = yield* Gate.updateWhenGated([a, a], Deferred.succeed(started, undefined)).pipe(
      Effect.forkScoped({ startImmediately: true }),
    );
    yield* Deferred.await(first.requestIdleRelease);
    yield* Deferred.await(second.requestIdleRelease);
    assert.isFalse(yield* Deferred.isDone(other.requestIdleRelease));
    yield* Scope.close(second.scope, yield* Effect.exit(Effect.void));
    assert.isFalse(yield* Deferred.isDone(started));
    yield* Scope.close(first.scope, yield* Effect.exit(Effect.void));
    yield* Fiber.join(update);
    assert.isTrue(yield* Deferred.isDone(started));
    yield* Scope.close(other.scope, yield* Effect.exit(Effect.void));
  }).pipe(Effect.provide(Gate.layer)),
);

it.effect("withdraws an interrupted drain and wakes the same live session for a retry", () =>
  Effect.gen(function* () {
    const session = yield* Gate.makeRunningSession(yield* Scope.make());
    yield* Gate.executeWhenGated(a, Effect.void, session);
    const request = session.requestIdleRelease;
    const update = yield* Gate.updateWhenGated([a], Effect.die("should not install")).pipe(
      Effect.forkScoped({ startImmediately: true }),
    );
    yield* Deferred.await(request);
    yield* Fiber.interrupt(update);
    assert.isFalse(yield* Deferred.isDone(session.requestIdleRelease));
    const retry = yield* Gate.updateWhenGated([a], Effect.succeed("ran")).pipe(
      Effect.forkScoped({ startImmediately: true }),
    );
    yield* Deferred.await(session.requestIdleRelease);
    yield* Scope.close(session.scope, yield* Effect.exit(Effect.void));
    assert.strictEqual(yield* Fiber.join(retry), "ran");
  }).pipe(Effect.provide(Gate.layer)),
);

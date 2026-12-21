// @effect-diagnostics nodeBuiltinImport:off - A second Node process probes an isolated update lock.
// Work lease tests adapted from T3 Code. Copyright (c) 2026 T3 Tools Inc. MIT license.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import {
  fileInstallingMarker,
  machineHasWork,
  makeProviderMaintenanceCommandCoordinator,
  ProviderMaintenanceLockDirectory,
  workLease,
} from "./providerMaintenanceCommandCoordinator.ts";

const makeDirectory = Effect.flatMap(FileSystem.FileSystem, (fs) =>
  fs.makeTempDirectoryScoped({ prefix: "tabs-test-provider-updates-" }),
);

const coordinator = (directory: string, lockWait = 5_000) =>
  makeProviderMaintenanceCommandCoordinator({
    makeAlreadyRunningError: (target) => `duplicate:${target}`,
    makeLockError: (target, reason) => `${reason}:${target}`,
    lockWait,
  }).pipe(Effect.provideService(ProviderMaintenanceLockDirectory, directory));

const target = { targetKey: "codex", lockKey: "shared/manager" };
const installation = { provider: "codex", location: "/home/account/bin/codex" };

it.live("keeps work visible until the last lease closes and ignores stale leases", () =>
  Effect.gen(function* () {
    const directory = yield* makeDirectory;
    const missing = NodePath.join(directory, "missing");
    assert.isFalse(yield* machineHasWork(missing));
    yield* Effect.scoped(
      Effect.gen(function* () {
        yield* workLease();
        assert.isTrue(yield* machineHasWork(directory));
        yield* Effect.scoped(workLease(directory));
        assert.isTrue(yield* machineHasWork());
      }),
    ).pipe(Effect.provideService(ProviderMaintenanceLockDirectory, directory));
    assert.isFalse(yield* machineHasWork(directory));
    const stale = NodePath.join(directory, "work-stale.lock");
    yield* Effect.promise(async () => {
      await NodeFSP.mkdir(stale);
      await NodeFSP.utimes(stale, 0, 0);
    });
    assert.isFalse(yield* machineHasWork(directory));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("refuses maintenance and work leases when the directory is unusable", () =>
  Effect.gen(function* () {
    const path = NodePath.join(yield* makeDirectory, "file");
    yield* Effect.promise(() => NodeFSP.writeFile(path, ""));
    const server = yield* coordinator(path);
    assert.isTrue(yield* machineHasWork(path));
    assert.isTrue(Exit.isFailure(yield* Effect.exit(workLease(path))));
    const run = Effect.die(new Error("An unguarded update ran"));
    const error = yield* Effect.flip(server.withCommandLock({ ...target, run }));
    assert.equal(error, "unavailable:codex");
    const marker = fileInstallingMarker(path);
    assert.isFalse(yield* marker.isInstalling(installation));
    assert.isTrue(Exit.isFailure(yield* Effect.exit(marker.hold(installation))));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("keeps the gate and idle check in the command directory and rejects redirected locks", () =>
  Effect.gen(function* () {
    const directory = yield* makeDirectory;
    const other = yield* makeDirectory;
    const link = NodePath.join(other, "redirected");
    yield* Effect.promise(() =>
      NodeFSP.symlink(directory, link, process.platform === "win32" ? "junction" : "dir"),
    );
    const server = yield* coordinator(directory);
    const redirected = yield* coordinator(link);
    const error = yield* Effect.flip(
      redirected.withCommandLock({ ...target, run: Effect.die(new Error("Followed a link")) }),
    );
    assert.equal(error, "unavailable:codex");
    assert.isTrue(yield* machineHasWork(link));
    yield* workLease(directory);
    yield* server
      .withCommandLock({
        ...target,
        run: Effect.scoped(
          Effect.gen(function* () {
            assert.isTrue(yield* machineHasWork());
            yield* fileInstallingMarker().hold(installation);
            assert.isTrue(yield* fileInstallingMarker(directory).isInstalling(installation));
            assert.isFalse(yield* fileInstallingMarker(link).isInstalling(installation));
            assert.isFalse(yield* fileInstallingMarker(other).isInstalling(installation));
          }),
        ),
      })
      .pipe(Effect.provideService(ProviderMaintenanceLockDirectory, other));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("matches installation markers by driver and location, including a missing command", () =>
  Effect.gen(function* () {
    const directory = yield* makeDirectory;
    const writer = fileInstallingMarker(directory);
    const reader = fileInstallingMarker();
    yield* Effect.scoped(
      Effect.gen(function* () {
        yield* writer.hold(installation);
        assert.isTrue(yield* reader.isInstalling(installation));
        assert.isTrue(yield* reader.isInstalling({ ...installation, location: null }));
        assert.isFalse(
          yield* reader.isInstalling({ ...installation, location: "/other/bin/codex" }),
        );
        assert.isFalse(yield* reader.isInstalling({ provider: "other", location: null }));
        assert.isFalse(yield* machineHasWork());
        assert.isTrue(Exit.isFailure(yield* Effect.exit(reader.hold(installation))));
      }),
    ).pipe(Effect.provideService(ProviderMaintenanceLockDirectory, directory));
    assert.isFalse(yield* writer.isInstalling(installation));
    assert.isFalse(yield* writer.isInstalling({ ...installation, location: null }));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("bounds local and cross-server waits without timing out a started command", () =>
  Effect.gen(function* () {
    const directory = yield* makeDirectory;
    const first = yield* coordinator(directory, 150);
    const second = yield* coordinator(directory, 150);
    const entered = yield* Deferred.make<void>();
    const finish = yield* Deferred.make<void>();
    const owner = yield* first
      .withCommandLock({
        ...target,
        run: Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(finish))),
      })
      .pipe(Effect.forkScoped);
    yield* Deferred.await(entered);
    const run = Effect.die(new Error("Contending update ran"));
    assert.equal(yield* Effect.flip(first.withCommandLock({ ...target, run })), "duplicate:codex");
    const contender = { ...target, targetKey: "other", run };
    assert.equal(yield* Effect.flip(first.withCommandLock(contender)), "busy:other");
    assert.equal(yield* Effect.flip(second.withCommandLock(contender)), "busy:other");
    assert.equal(
      yield* second.withCommandLock({
        ...target,
        lockKey: "independent",
        run: Effect.succeed("ok"),
      }),
      "ok",
    );
    yield* Deferred.succeed(finish, undefined);
    yield* Fiber.join(owner);
    for (const server of [first, second]) {
      assert.equal(yield* server.withCommandLock({ ...contender, run: Effect.succeed(42) }), 42);
    }
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);
const lockModule = NodeModule.createRequire(import.meta.url).resolve("proper-lockfile");
const probeLock = (file: string) =>
  Effect.promise(async () => {
    const { stdout } = await execFile(process.execPath, [
      "-e",
      `
        const { lock } = require(process.argv[1]);
        lock(process.argv[2], { realpath: false }).then(async release => {
          await release();
          process.stdout.write("acquired");
        }, error => {
          if (error.code !== "ELOCKED") throw error;
          process.stdout.write("blocked");
        });
      `,
      lockModule,
      file,
    ]);
    return stdout;
  });

it.live("excludes another process and releases its target and lock on interruption", () =>
  Effect.gen(function* () {
    const directory = yield* makeDirectory;
    const server = yield* coordinator(directory);
    const entered = yield* Deferred.make<void>();
    const owner = yield* server
      .withCommandLock({
        ...target,
        run: Deferred.succeed(entered, undefined).pipe(Effect.andThen(Effect.never)),
      })
      .pipe(Effect.forkScoped);
    yield* Deferred.await(entered);
    const names = yield* Effect.promise(() => NodeFSP.readdir(directory));
    assert.lengthOf(names, 1);
    assert.match(names[0]!, /^[a-f0-9]{32}\.lock$/u);
    const file = NodePath.join(directory, names[0]!.slice(0, -5));
    assert.equal(yield* probeLock(file), "blocked");
    yield* Fiber.interrupt(owner);
    assert.equal(yield* probeLock(file), "acquired");
    assert.equal(yield* server.withCommandLock({ ...target, run: Effect.succeed("done") }), "done");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

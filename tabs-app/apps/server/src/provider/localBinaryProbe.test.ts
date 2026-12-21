import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";

import { isLauncherExecutable, makeLocalBinaryProbeCache } from "./localBinaryProbe.ts";

const fixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: "tabs-binary-probe-" });
  const probePath = path.join(directory, "result.json");
  const executablePath = path.join(directory, "provider");
  const options = { fs, path, probePath };
  const input = { executablePath, fingerprint: "unchanged", persists: true };
  return { options, input, cache: makeLocalBinaryProbeCache(options) };
});

it.effect("rechecks a generic launcher after five minutes and never persists it", () =>
  Effect.gen(function* () {
    const { options, input, cache } = yield* fixture;
    let calls = 0;
    const probe = cache.probe({
      ...input,
      persists: false,
      run: Effect.sync(() => `1.0.${++calls}`),
    });
    expect(yield* probe).toBe("1.0.1");
    yield* TestClock.adjust("299 seconds");
    expect(yield* probe).toBe("1.0.1");
    yield* TestClock.adjust("1 second");
    expect(yield* probe).toBe("1.0.2");
    expect(yield* options.fs.exists(options.probePath)).toBe(false);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("clearing a probe invalidates disk and memory and prevents stale in-flight writes", () =>
  Effect.gen(function* () {
    const { options, input, cache } = yield* fixture;
    yield* cache.probe({ ...input, run: Effect.succeed("1.0.0") });
    const reloaded = makeLocalBinaryProbeCache(options);
    const probe = reloaded.probe({ ...input, run: Effect.succeed("2.0.0") });
    expect(yield* probe).toBe("1.0.0");
    reloaded.clear();
    expect(yield* probe).toBe("2.0.0");
    const started = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const previous = yield* reloaded
      .probe({
        ...input,
        fingerprint: "changed",
        run: Deferred.succeed(started, undefined).pipe(
          Effect.andThen(Deferred.await(release)),
          Effect.as("3.0.0"),
        ),
      })
      .pipe(Effect.forkScoped);
    yield* Deferred.await(started);
    reloaded.clear();
    yield* reloaded.probe({ ...input, run: Effect.succeed("4.0.0") });
    yield* Deferred.succeed(release, undefined);
    yield* Fiber.join(previous);
    const restarted = makeLocalBinaryProbeCache(options);
    expect(yield* restarted.probe({ ...input, run: Effect.succeed("unexpected") })).toBe("4.0.0");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("recognizes shebangs, version managers and Windows shim markers", () =>
  Effect.gen(function* () {
    const {
      options: { fs, path },
      input: { executablePath },
    } = yield* fixture;
    const launcher = (realExecutablePath: string, platform: NodeJS.Platform = "linux") =>
      isLauncherExecutable({ fs, path, realExecutablePath, platform });
    yield* fs.writeFileString(executablePath, "#!/bin/sh\n");
    expect(yield* launcher(executablePath)).toBe(true);
    expect(yield* launcher(path.join(path.dirname(executablePath), "volta-shim"))).toBe(true);
    expect(yield* launcher("mise.exe", "win32")).toBe(true);
    expect(yield* launcher("agent.cmd", "win32")).toBe(true);
    expect(yield* launcher(`${executablePath}.exe`, "win32")).toBe(false);
    yield* fs.writeFileString(`${executablePath}.shim`, "installed");
    expect(yield* launcher(`${executablePath}.exe`, "win32")).toBe(true);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

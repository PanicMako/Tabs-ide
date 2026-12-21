// Adapted from T3 Code, Copyright (c) 2026 T3 Tools Inc. (MIT).
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@tabs/contracts";
import { HostProcessEnvironment, HostProcessPlatform } from "@tabs/shared/hostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { HttpClient, HttpClientResponse } from "effect/unstable/http";
import { ChildProcess, ChildProcessSpawner } from "effect/unstable/process";

import {
  homebrewOwnershipFromCommandPath,
  parseHomebrewLatestVersion,
  resolveHomebrew,
} from "./providerHomebrew.ts";
import { installationTargetKey } from "./providerInstallationIdentity.ts";
import {
  enrichProviderSnapshotWithVersionAdvisory,
  makePackageManagedProviderMaintenanceResolver,
  resolveProviderMaintenanceCapabilitiesEffect,
} from "./providerMaintenance.modern.ts";

const codex = ProviderDriverKind.make("codex");
const formula = { prefix: "/opt/homebrew", kind: "formula", name: "claude-code" } as const;
const cask = { prefix: "/usr/local", kind: "cask", name: "codex" } as const;
const windows = HostProcessPlatform.defaultValue() === "win32";

it("recognizes safe keg and cask tokens and rejects incomplete or option-shaped paths", () => {
  expect(
    homebrewOwnershipFromCommandPath("/opt/homebrew/Cellar/claude-code@latest/2.1.0/bin/claude"),
  ).toEqual({ ...formula, name: "claude-code@latest" });
  expect(homebrewOwnershipFromCommandPath("/usr/local/Caskroom/codex/0.148.0/codex")).toEqual(cask);
  for (const path of [
    "/usr/local/bin/codex",
    "/usr/local/Caskroom/codex/0.148.0",
    "relative/Cellar/codex/1/bin/codex",
    "/usr/Cellar/--force/1/bin/tool",
    "/usr/Cellar/../1/bin/tool",
    "/usr/Cellar/codex/../bin/tool",
    "/usr/Cellar/codex;touch/1/bin/tool",
    "/usr/Cellar/bad\nname/1/tool",
    "/usr//Cellar/name/1/tool",
  ])
    expect(homebrewOwnershipFromCommandPath(path)).toBeNull();
});

it("parses the selected v2 entry, normalizes cask build suffixes and rejects invalid releases", () => {
  expect(
    parseHomebrewLatestVersion('{"formulae":[{"versions":{"stable":"2.1.5"}}]}', formula),
  ).toBe("2.1.5");
  expect(parseHomebrewLatestVersion('{"casks":[{"version":"1.2.3,456"}]}', cask)).toBe("1.2.3");
  for (const value of [
    "not json",
    "{}",
    '{"casks":[{"version":"latest"}]}',
    '{"casks":[{"token":"other","version":"1.2.3"}]}',
    '{"casks":[{"version":"1.2.3"},{"version":"2.0.0"}]}',
    '{"casks":[{"version":"3.2.1;extra"}]}',
    '{"casks":[{"version":"0.1.9007199254740992"}]}',
  ])
    expect(parseHomebrewLatestVersion(value, cask)).toBeNull();
});

const fixture = Effect.fn("Homebrew.fixture")(function* (kind: "formula" | "cask" = "formula") {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs
    .makeTempDirectoryScoped({ prefix: "tabs-homebrew-" })
    .pipe(Effect.flatMap((dir) => fs.realPath(dir)));
  const prefix = path.join(root, "brew prefix");
  const wrapper = path.join(root, "wrapper", "brew");
  const own = path.join(prefix, "bin", "brew");
  const token = kind === "formula" ? "claude-code" : "codex";
  const binary = path.join(
    prefix,
    kind === "formula" ? "Cellar" : "Caskroom",
    token,
    "1.0.0",
    "bin",
    token,
  );
  const provider = kind === "formula" ? ProviderDriverKind.make("claudeAgent") : codex;
  for (const file of [wrapper, own, binary]) {
    yield* fs.makeDirectory(path.dirname(file), { recursive: true });
    // Never run the fixture files. All subprocesses must use our recording spawner.
    yield* fs.writeFileString(file, "fixture", { mode: 0o755 });
  }
  const prefixAlias = path.join(root, "alias");
  yield* fs.symlink(prefix, prefixAlias);
  const env = {
    PATH: path.dirname(wrapper),
    HOME: root,
    AI_GATEWAY_API_KEY: "secret",
    NODE_OPTIONS: "bad",
    LD_PRELOAD: "/untrusted",
    HOMEBREW_PREFIX: "/unverified/prefix",
  };
  const local = (overrides: Record<string, unknown> = {}) =>
    kind === "formula"
      ? JSON.stringify({
          formulae: [
            {
              name: token,
              tap: "homebrew/core",
              installed: [{ version: "1.0.0" }],
              versions: { stable: "1.0.0" },
              ...overrides,
            },
          ],
        })
      : JSON.stringify({
          casks: [
            {
              token,
              tap: "homebrew/cask",
              installed: "1.0.0",
              version: "1.0.0",
              ...overrides,
            },
          ],
        });
  const api =
    kind === "formula"
      ? { name: token, tap: "homebrew/core", versions: { stable: "1.1.0" } }
      : { token, tap: "homebrew/cask", version: "1.1.0,1234" };
  const state = {
    wrapperPrefix: prefixAlias,
    ownPrefix: prefix,
    config: `HOMEBREW_PREFIX: ${prefix}\n`,
    info: local(),
    reply: () => Response.json(api),
    fail: "",
    stall: false,
  };
  const requests: string[] = [];
  const calls: string[] = [];
  const begun = yield* Deferred.make<void>();
  const client = HttpClient.make((request) => {
    requests.push(request.url);
    if (state.stall) return Deferred.succeed(begun, undefined).pipe(Effect.andThen(Effect.never));
    return Effect.succeed(HttpClientResponse.fromWeb(request, state.reply()));
  });
  const spawner = ChildProcessSpawner.make((command) => {
    if (!ChildProcess.isStandardCommand(command)) return Effect.die("Unexpected pipeline");
    const { command: executable, args, options } = command;
    expect([wrapper, own]).toContain(executable);
    expect(options).toMatchObject({
      extendEnv: false,
      shell: false,
      stdin: "ignore",
      stderr: "ignore",
    });
    expect(options.env).not.toHaveProperty("AI_GATEWAY_API_KEY");
    expect(options.env).not.toHaveProperty("NODE_OPTIONS");
    expect(options.env).not.toHaveProperty("LD_PRELOAD");
    const subcommand = args.join(" ");
    if (subcommand === "--prefix") expect(options.env).not.toHaveProperty("HOMEBREW_PREFIX");
    else expect(options.env?.HOMEBREW_PREFIX).toBe(prefix);
    if (!["--prefix", "config", `info --json=v2 ${token}`].includes(subcommand))
      return Effect.die("Unexpected brew command");
    if (subcommand !== "config") expect(options.env?.HOMEBREW_NO_AUTO_UPDATE).toBe("1");
    calls.push([executable === wrapper ? "wrapper" : "own", subcommand].join(" "));
    const output =
      subcommand === "--prefix"
        ? executable === wrapper
          ? state.wrapperPrefix
          : state.ownPrefix
        : subcommand === "config"
          ? state.config
          : state.info;
    return Effect.succeed(
      ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(1),
        exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(state.fail === subcommand ? 1 : 0)),
        isRunning: Effect.succeed(false),
        kill: () => Effect.void,
        unref: Effect.succeed(Effect.void),
        stdin: Sink.drain,
        stdout: Stream.encodeText(Stream.make(output)),
        stderr: Stream.empty,
        all: Stream.empty,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      }),
    );
  });
  const resolve = (
    overrides: NodeJS.ProcessEnv = {},
    command = binary,
    host: NodeJS.ProcessEnv = {},
  ) =>
    resolveHomebrew(
      {
        binaryPath: command,
        resolvedCommandPath: command,
        realCommandPath: command,
        platform: "darwin",
        env: { ...env, ...overrides },
      },
      provider,
      "@example/provider",
    ).pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.provideService(HostProcessEnvironment, host),
    );
  const lookUp = (owner: Effect.Success<ReturnType<typeof resolve>>, fresh = false) => {
    if (!owner?.lookupLatestVersion) throw new Error("Expected a deferred release lookup");
    return owner
      .lookupLatestVersion(fresh)
      .pipe(Effect.provideService(HttpClient.HttpClient, client));
  };
  return {
    env,
    client,
    spawner,
    resolve,
    lookUp,
    state,
    fs,
    prefix,
    own,
    wrapper,
    local,
    api,
    binary,
    requests,
    calls,
    begun,
  };
});

it.layer(NodeServices.layer)("Homebrew", (it) => {
  it.effect.skipIf(windows)(
    "keeps the shared resolver local until provider update checks are enabled",
    () =>
      Effect.gen(function* () {
        const f = yield* fixture("cask");
        const provider: ServerProvider = {
          instanceId: ProviderInstanceId.make("codex-fixture"),
          driver: codex,
          version: "1.0.0",
          status: "ready",
          enabled: true,
          installed: true,
          checkedAt: "2026-04-10T00:00:00.000Z",
          auth: { status: "authenticated" },
          models: [],
          skills: [],
          slashCommands: [],
        };
        const resolver = makePackageManagedProviderMaintenanceResolver({
          provider: codex,
          npmPackageName: "@openai/codex",
          nativeUpdate: { args: ["update"] },
        });
        const owner = yield* resolveProviderMaintenanceCapabilitiesEffect(resolver, {
          binaryPath: f.binary,
          env: f.env,
        }).pipe(
          Effect.provideService(HostProcessPlatform, "darwin"),
          Effect.provideService(HostProcessEnvironment, {}),
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, f.spawner),
        );
        const advisory = (enableProviderUpdateChecks: boolean) =>
          enrichProviderSnapshotWithVersionAdvisory(provider, owner, {
            enableProviderUpdateChecks,
          }).pipe(Effect.provideService(HttpClient.HttpClient, f.client));
        expect((yield* advisory(false)).versionAdvisory).toMatchObject({
          latestVersion: null,
          canUpdate: false,
        });
        expect(f.calls).toEqual(["wrapper --prefix"]);
        expect(f.requests).toEqual([]);
        expect((yield* advisory(true)).versionAdvisory).toMatchObject({
          latestVersion: "1.1.0",
          status: "behind_latest",
          canUpdate: true,
          updateCommand: "brew upgrade --cask codex",
        });
        expect(f.requests).toEqual(["https://formulae.brew.sh/api/cask/codex.json"]);
      }).pipe(Effect.scoped),
  );
  it.effect.skipIf(windows)(
    "prefers an owning wrapper and falls back to the verified keg executable",
    () =>
      Effect.gen(function* () {
        const f = yield* fixture();
        const wrapped = yield* f.resolve();
        expect(wrapped).toMatchObject({
          update: {
            executable: f.wrapper,
            command: "brew upgrade claude-code",
            args: ["upgrade", "claude-code"],
            lockKey: "homebrew",
          },
          commandPath: f.binary,
          requireVerifiedLatestVersion: true,
          latestVersion: null,
        });
        expect(wrapped?.update?.env).not.toHaveProperty("AI_GATEWAY_API_KEY");
        expect(f.calls).toEqual(["wrapper --prefix"]);
        f.state.wrapperPrefix = f.prefix + "/bin";
        const fallback = yield* f.resolve();
        expect(fallback?.update?.executable).toBe(f.own);
        expect(installationTargetKey(wrapped!)).not.toBe(installationTargetKey(fallback!));
        expect(f.calls.slice(-2)).toEqual(["wrapper --prefix", "own --prefix"]);
        expect((yield* f.resolve({ PATH: "" }))?.update?.executable).toBe(f.own);
        f.state.ownPrefix = "/somewhere-else";
        expect((yield* f.resolve())?.update).toBeNull();
        f.state.wrapperPrefix = "./relative";
        yield* f.fs.chmod(f.own, 0o644);
        expect((yield* f.resolve())?.update).toBeNull();
        expect(f.requests).toEqual([]);
        expect(f.calls.every((call) => call.endsWith("--prefix"))).toBe(true);
      }).pipe(Effect.scoped),
  );

  it.effect.skipIf(windows)(
    "never probes unrelated packages or treats an unconfirmed keg as native",
    () =>
      Effect.gen(function* () {
        const f = yield* fixture();
        expect(yield* f.resolve({}, "/usr/local/bin/claude")).toBeNull();
        for (const token of ["mise", "node", "another-package", "--force"]) {
          expect(
            (yield* f.resolve({}, f.binary.replace("/claude-code/", `/${token}/`)))?.update,
          ).toBeNull();
        }
        expect(f.calls).toEqual([]);
        f.state.fail = "--prefix";
        const unverified = yield* f.resolve();
        expect(unverified).toMatchObject({ update: null, latestVersion: null });
        expect(unverified?.lookupLatestVersion).toBeUndefined();
      }).pipe(Effect.scoped),
  );

  for (const kind of ["formula", "cask"] as const) {
    it.effect.skipIf(windows)(
      `reads a newer ${kind} without running brew update and forgets withdrawn releases`,
      () =>
        Effect.gen(function* () {
          const f = yield* fixture(kind);
          const owner = yield* f.resolve();
          const name = kind === "formula" ? "claude-code" : "codex";
          expect(owner?.update?.args).toEqual(
            kind === "cask" ? ["upgrade", "--cask", name] : ["upgrade", name],
          );
          expect(f.calls).toEqual(["wrapper --prefix"]);
          expect(f.requests).toEqual([]);
          const read = f.lookUp(owner);
          expect(yield* Effect.all([read, read], { concurrency: 2 })).toEqual(["1.1.0", "1.1.0"]);
          expect(f.requests).toEqual([`https://formulae.brew.sh/api/${kind}/${name}.json`]);
          expect(f.calls).toEqual([
            "wrapper --prefix",
            "wrapper config",
            `wrapper info --json=v2 ${name}`,
          ]);
          f.state.reply = () => new Response("gone", { status: 410 });
          expect(yield* f.lookUp(owner, true)).toBeNull();
          expect(yield* read).toBeNull();
          expect(f.requests).toHaveLength(2);
        }).pipe(Effect.scoped),
    );
  }

  it.effect.skipIf(windows)(
    "respects Homebrew settings, private taps and failed config probes",
    () =>
      Effect.gen(function* () {
        const f = yield* fixture();
        const hostOptOut = yield* f.resolve({}, f.binary, { HOMEBREW_NO_AUTO_UPDATE: "1" });
        expect(yield* f.lookUp(hostOptOut)).toBe("1.0.0");
        for (const key of [
          "HOMEBREW_NO_AUTO_UPDATE",
          "HOMEBREW_NO_INSTALL_FROM_API",
          "HOMEBREW_API_DOMAIN",
          "HOMEBREW_CORE_GIT_REMOTE",
          "HOMEBREW_AUTO_UPDATE_SECS",
        ]) {
          const optedOut = yield* f.resolve({ [key]: "set" });
          expect(optedOut?.update?.env?.HOMEBREW_NO_AUTO_UPDATE).toBe("1");
          expect(yield* f.lookUp(optedOut)).toBe("1.0.0");
          f.state.config = `HOMEBREW_PREFIX: ${f.prefix}\n${key}: set\n`;
          expect(yield* f.lookUp(yield* f.resolve())).toBe("1.0.0");
        }
        f.state.config = `HOMEBREW_PREFIX: ${f.prefix}\n`;
        f.state.fail = "config";
        expect(yield* f.lookUp(yield* f.resolve())).toBe("1.0.0");
        f.state.fail = "";
        f.state.info = f.local({ tap: "organization/private", versions: { stable: "1.2.0" } });
        expect(yield* f.lookUp(yield* f.resolve())).toBe("1.2.0");
        expect(f.requests).toEqual([]);
      }).pipe(Effect.scoped),
  );

  it.effect.skipIf(windows)(
    "rejects unrelated, disabled, pinned, malformed and oversized metadata",
    () =>
      Effect.gen(function* () {
        const f = yield* fixture();
        const owner = yield* f.resolve();
        for (const info of [
          "",
          "{",
          f.local({ name: "other" }),
          f.local({ installed: [{ version: "2.0.0" }] }),
          f.local({ pinned: true }),
          f.local({ disabled: true }),
          f.local() + " ".repeat(262144),
        ]) {
          f.state.info = info;
          expect(yield* f.lookUp(owner, true)).toBeNull();
        }
        expect(f.requests).toEqual([]);
        f.state.info = f.local();
        for (const entry of [
          { ...f.api, name: "other" },
          { ...f.api, tap: "other" },
          { ...f.api, disabled: true },
          { ...f.api, versions: { stable: "latest" } },
          { ...f.api, huge: "x".repeat(262144) },
        ]) {
          f.state.reply = () => Response.json(entry);
          expect(yield* f.lookUp(owner, true)).toBeNull();
        }
      }).pipe(Effect.scoped),
  );

  it.effect.skipIf(windows)("bounds stalled official release checks", () =>
    Effect.gen(function* () {
      const f = yield* fixture();
      f.state.stall = true;
      const pending = yield* f.lookUp(yield* f.resolve()).pipe(Effect.forkChild);
      yield* Deferred.await(f.begun);
      yield* TestClock.adjust("4 seconds");
      expect(yield* Fiber.join(pending)).toBeNull();
    }).pipe(Effect.scoped),
  );
});

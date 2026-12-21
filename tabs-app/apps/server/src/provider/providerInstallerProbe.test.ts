// Cases adapted from T3 Code. Copyright (c) 2026 T3 Tools Inc. MIT license.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@tabs/contracts";
import { HostProcessEnvironment, HostProcessPlatform } from "@tabs/shared/hostProcess";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { HttpClient, HttpClientResponse } from "effect/unstable/http";
import { ChildProcess, ChildProcessSpawner } from "effect/unstable/process";
import {
  makePackageManagedProviderMaintenanceResolver,
  resolveProviderMaintenanceCapabilitiesEffect,
  makeTargetedProviderUpdateAction,
} from "./providerMaintenance.modern.ts";
import {
  enrichProviderSnapshotWithVersionAdvisory,
  resolveLatestProviderVersion,
} from "./providerMaintenance.ts";
import {
  hostRegistryPolicy,
  installationTargetKey,
  providerUpdateEnvironment,
} from "./providerInstallationIdentity.ts";

const win = HostProcessPlatform.defaultValue() === "win32";
const tool = "@example/cli";
const driver = ProviderDriverKind.make("package");
const resolver = makePackageManagedProviderMaintenanceResolver({
  provider: driver,
  npmPackageName: tool,
  nativeUpdate: null,
});
const snapshot: ServerProvider = {
  driver,
  instanceId: ProviderInstanceId.make("package"),
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth: { status: "unknown" },
  checkedAt: "2026-12-01T00:00:00.000Z",
  models: [],
  skills: [],
  slashCommands: [],
};
const noHttp = HttpClient.make(() => Effect.die("unexpected registry request"));

const fixture = Effect.fn("installerProbe.fixture")(function* (
  manager: "npm" | "pnpm" | "vp" | "bun",
  compiler = "10.4.0",
  hostPolicy: NodeJS.ProcessEnv = {},
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* fs
    .makeTempDirectoryScoped({ prefix: "tabs-installer-test-" })
    .pipe(Effect.flatMap((d) => fs.realPath(d)));
  const root = path.join(
    home,
    { npm: "global prefix", pnpm: ".local/share/pnpm", vp: ".vite-plus", bun: ".bun" }[manager],
  );
  const cli = path.join(
    root,
    manager === "npm"
      ? "lib/node_modules/@example/cli/cli.js"
      : manager === "pnpm"
        ? "cli"
        : "bin/cli",
  );
  const bin = path.join(home, "tools");
  for (const file of [cli, path.join(bin, manager)]) {
    yield* fs.makeDirectory(path.dirname(file), { recursive: true });
    yield* fs.writeFileString(file, "#!/bin/sh\nexit 117\n");
    yield* fs.chmod(file, 0o700);
  }
  const env = {
    HOME: home,
    PATH: bin,
    APPIMAGE: "/mounted/app",
    NODE_OPTIONS: "--bad",
    ANTHROPIC_API_KEY: "private",
    META_API_KEY: "private",
  };
  const calls: Array<{ file: string; args: ReadonlyArray<string>; env: NodeJS.ProcessEnv }> = [];
  const replies = new Map<string, string>([
    ["--version", compiler],
    ["outdated", JSON.stringify({ [tool]: { latest: "1.1.0" } })],
    [
      "env",
      JSON.stringify({
        node: { installed: true, source: "managed", bin_path: path.join(home, "node/bin/node") },
      }),
    ],
    ["pack", "example-cli-1.1.0.tgz"],
  ]);
  const entered = yield* Deferred.make<void>();
  const spawner = ChildProcessSpawner.make((c) => {
    if (!ChildProcess.isStandardCommand(c)) return Effect.die("Unexpected pipeline");
    expect(c.options.extendEnv).toBe(false);
    const env = c.options.env ?? {};
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(env.META_API_KEY).toBeUndefined();
    expect(env.NODE_OPTIONS).toBeUndefined();
    expect(env.APPIMAGE).toBeUndefined();
    calls.push({ file: c.command, args: c.args, env });
    const body = replies.get(c.args[0]!) ?? "";
    const exit = c.args[0] === "outdated" && manager !== "bun" ? 1 : 0;
    return Effect.succeed(
      ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(1),
        exitCode:
          body === "stall"
            ? Deferred.succeed(entered, undefined).pipe(Effect.andThen(Effect.never))
            : Effect.succeed(ChildProcessSpawner.ExitCode(exit)),
        isRunning: Effect.succeed(false),
        kill: () => Effect.void,
        unref: Effect.succeed(Effect.void),
        stdin: Sink.drain,
        stdout: Stream.encodeText(Stream.make(body)),
        stderr: Stream.empty,
        all: Stream.empty,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      }),
    );
  });
  const resolve = resolveProviderMaintenanceCapabilitiesEffect(resolver, {
    binaryPath: cli,
    env,
  }).pipe(
    Effect.provideService(HostProcessEnvironment, { ...env, ...hostPolicy }),
    Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
  );
  const owner = yield* resolve;
  const read = (fresh = false) =>
    resolveLatestProviderVersion(owner, { fresh }).pipe(
      Effect.provideService(HttpClient.HttpClient, noHttp),
    );
  return { owner, read, calls, replies, root, home, entered, resolve };
});

it.layer(NodeServices.layer)("installer eligibility", (it) => {
  it.effect.skipIf(win)(
    "uses only the configured global prefix and refuses a broken, conflicting or malformed npm reply",
    () =>
      Effect.gen(function* () {
        const f = yield* fixture("npm");
        const disabled = yield* enrichProviderSnapshotWithVersionAdvisory(snapshot, f.owner, {
          enableProviderUpdateChecks: false,
        }).pipe(Effect.provideService(HttpClient.HttpClient, noHttp));
        expect(disabled.versionAdvisory?.canUpdate).toBe(false);
        expect(f.calls).toEqual([]);
        expect(yield* f.read()).toBe("1.1.0");
        expect(f.calls[0]?.args).toEqual(["outdated", "-g", "--prefix", f.root, "--json", tool]);
        expect(f.owner.update?.command).toContain("'" + f.root + "'");
        f.replies.set(
          "outdated",
          JSON.stringify({ [tool]: [{ latest: "1.2.0" }, { latest: "1.2.0" }] }),
        );
        expect(yield* f.read()).toBe("1.1.0");
        expect(yield* f.read(true)).toBe("1.2.0");
        for (const invalid of [
          "offline",
          '{"error":{"code":"ERESOLVE"}}',
          JSON.stringify({ [tool]: [{ latest: "1.1.0" }, { latest: "1.2.0" }] }),
          JSON.stringify({ [tool]: { latest: "1.2.0\\ncommand" } }),
          JSON.stringify({ [tool]: { latest: "9999999999999999999.0.0" } }),
          " ".repeat(300000),
        ]) {
          f.replies.set("outdated", invalid);
          expect(yield* f.read(true)).toBeNull();
        }
        expect(f.calls.every((c) => c.args[0] === "outdated")).toBe(true);
        f.replies.set("outdated", "{}");
        f.replies.set("ls", JSON.stringify({ dependencies: { [tool]: { version: "1.0.0" } } }));
        expect(yield* f.read(true)).toBe("1.0.0");
      }),
  );
  it.effect.skipIf(win)(
    "shares one ordinary probe across accounts using the identical installation and binds the reviewed manager",
    () =>
      Effect.gen(function* () {
        const f = yield* fixture("npm", "10.4.0", {
          NPM_CONFIG_REGISTRY: "https://packages.example/registry/",
          npm_config_userconfig: "/custom/.npmrc",
        });
        const other = yield* f.resolve;
        expect(other.update?.resolvedExecutable).toBe(f.home + "/tools/npm");
        expect(other.update?.managerTarget).toBe(other.update?.resolvedExecutable);
        const second = resolveLatestProviderVersion(other).pipe(
          Effect.provideService(HttpClient.HttpClient, noHttp),
        );
        expect(yield* Effect.all([f.read(), second], { concurrency: "unbounded" })).toEqual([
          "1.1.0",
          "1.1.0",
        ]);
        expect(f.calls).toHaveLength(1);
        const env = f.calls[0]!.env;
        expect(env).toMatchObject({
          npm_config_registry: "https://packages.example/registry/",
          npm_config_userconfig: "/custom/.npmrc",
        });
        const fs = yield* FileSystem.FileSystem;
        expect(yield* fs.exists(env.npm_config_cache!)).toBe(false);
        const manager = other.update!.resolvedExecutable!;
        yield* fs.rename(manager, manager + ".new");
        yield* fs.symlink(manager + ".new", manager);
        expect(yield* f.read(true)).toBeNull();
        expect(f.calls).toHaveLength(1);
        expect(installationTargetKey(yield* f.resolve)).not.toEqual(installationTargetKey(other));
      }),
  );
  it.effect.skipIf(win)(
    "does not drop an unrepresentable private registry and query a public mirror",
    () =>
      Effect.gen(function* () {
        const f = yield* fixture("npm", "10.4.0", {
          NPM_CONFIG_REGISTRY: "https://user:private@registry.invalid/",
        });
        expect(yield* f.read()).toBeNull();
        expect(f.calls).toHaveLength(0);
        expect(JSON.stringify(f.owner)).not.toContain("private@");
      }),
  );
  it.effect.skipIf(win)("times out a stuck manager and permits a fresh retry", () =>
    Effect.gen(function* () {
      const f = yield* fixture("npm");
      f.replies.set("outdated", "stall");
      const fiber = yield* Effect.forkChild(f.read());
      yield* Deferred.await(f.entered);
      yield* TestClock.adjust("5 seconds");
      expect(yield* Fiber.join(fiber)).toBeNull();
      f.replies.set("outdated", JSON.stringify({ [tool]: { latest: "1.1.0" } }));
      expect(yield* f.read(true)).toBe("1.1.0");
    }).pipe(Effect.provide(TestClock.layer())),
  );
  it.effect.skipIf(win)(
    "keeps simultaneous accounts with different package homes and PATHs separate",
    () =>
      Effect.gen(function* () {
        const [one, two] = yield* Effect.all([fixture("npm"), fixture("npm")], {
          concurrency: "unbounded",
        });
        two.replies.set("outdated", JSON.stringify({ [tool]: { latest: "1.3.0" } }));
        expect(
          yield* Effect.all([one.read(), one.read(), two.read()], { concurrency: "unbounded" }),
        ).toEqual(["1.1.0", "1.1.0", "1.3.0"]);
        expect(one.calls).toHaveLength(1);
        expect(two.calls).toHaveLength(1);
      }),
  );
  it.effect.skipIf(win)(
    "queries the release pin pnpm can actually install and grants a build only on supporting versions",
    () =>
      Effect.gen(function* () {
        for (const [version, allow] of [
          ["10.3.0", false],
          ["10.4.0", true],
          ["11.1.0", true],
          ["unknown", false],
        ] as const) {
          const f = yield* fixture("pnpm", version);
          const cmd = makeTargetedProviderUpdateAction(f.owner, "1.1.0");
          expect(cmd?.args).toEqual([
            "add",
            "-g",
            ...(allow ? ["--allow-build=" + tool] : []),
            tool + "@1.1.0",
          ]);
          expect(cmd?.env?.PNPM_HOME).toBe(f.root);
          expect(yield* f.read()).toBe("1.1.0");
          f.replies.set("outdated", "{}");
          f.replies.set("ls", JSON.stringify([{ dependencies: { [tool]: { version: "1.0.0" } } }]));
          expect(yield* f.read(true)).toBe("1.0.0");
          expect(f.calls.at(-1)?.args).toContain("--reporter=silent");
        }
      }),
  );
  it.effect.skipIf(win)("reads Bun's eligible Latest column, ignoring the Update range", () =>
    Effect.gen(function* () {
      const f = yield* fixture("bun");
      f.replies.set(
        "outdated",
        "| other | 1.0.0 | 1.0.3 | 1.6.0 |\n| @example/cli | 1.0.0 | 1.0.3 | 1.2.1 * |",
      );
      expect(yield* f.read()).toBe("1.2.1");
      expect(f.calls[0]?.env).toMatchObject({ FORCE_COLOR: "0", BUN_INSTALL: f.root });
      f.replies.set("outdated", "| other | 1.0.0 | 1.0.3 | 1.6.0 |");
      expect(yield* f.read(true)).toBeNull();
    }),
  );
  it.effect.skipIf(win)(
    "uses only the manager paired with Vite+'s selected runtime and disables install scripts during a dry run",
    () =>
      Effect.gen(function* () {
        const f = yield* fixture("vp");
        expect(yield* f.read()).toBe("1.1.0");
        expect(f.calls[0]?.env?.VP_HOME).toBe(f.root);
        expect(f.calls[1]?.file).toBe(f.home + "/node/bin/npm");
        expect(f.calls[1]?.args).toEqual([
          "pack",
          "--dry-run",
          "--ignore-scripts",
          "--json=false",
          "--global",
          tool + "@latest",
        ]);
        f.replies.set("pack", "bad-1.2.3.tgz");
        expect(yield* f.read(true)).toBeNull();
        f.replies.set(
          "env",
          JSON.stringify({
            node: { source: "system PATH", installed: true, bin_path: "/usr/bin/node" },
          }),
        );
        expect(yield* f.read(true)).toBeNull();
        expect(f.calls.at(-1)?.args[0]).toBe("env");
      }),
  );
  it.effect("bounds a fallback registry response even after headers arrive", () =>
    Effect.gen(function* () {
      const pending = yield* Deferred.make<void>();
      const http = HttpClient.make((req) =>
        Deferred.succeed(pending, undefined).pipe(
          Effect.as(HttpClientResponse.fromWeb(req, new Response(new ReadableStream()))),
        ),
      );
      const read = resolveLatestProviderVersion(
        { provider: driver, packageName: tool, update: null },
        { fresh: true },
      ).pipe(Effect.provideService(HttpClient.HttpClient, http));
      const fiber = yield* Effect.forkChild(read);
      yield* Deferred.await(pending);
      yield* TestClock.adjust("4 seconds");
      expect(yield* Fiber.join(fiber)).toBeNull();
    }).pipe(Effect.provide(TestClock.layer())),
  );
});

it("only allows installer-specific locations for the matching manager", () => {
  const account = {
    VP_HOME: "/vp",
    MISE_DATA_DIR: "/mise",
    MISE_INSTALLS_DIR: "relative",
    MISE_EXECUTE: "bad",
    NPM_TOKEN: "private",
  };
  expect(providerUpdateEnvironment({}, account, "vite-plus-global")).toEqual({ VP_HOME: "/vp" });
  expect(providerUpdateEnvironment({}, account, "mise")).toEqual({ MISE_DATA_DIR: "/mise" });
  expect(providerUpdateEnvironment({}, account, "npm-global:/x")).toEqual({});
});

it("restricts custom package registry settings to the host and selected package manager", () => {
  const host = {
    NPM_CONFIG_REGISTRY: "https://registry.example/",
    NPM_CONFIG_USERCONFIG: "/config/npmrc",
    NPM_TOKEN: "unused",
  };
  expect(
    providerUpdateEnvironment(
      host,
      { npm_config_registry: "https://untrusted.invalid/" },
      "npm-global:/tools",
    ),
  ).toEqual({
    npm_config_registry: host.NPM_CONFIG_REGISTRY,
    npm_config_userconfig: host.NPM_CONFIG_USERCONFIG,
  });
  expect(providerUpdateEnvironment(host, {}, "mise")).toEqual({});
  expect(hostRegistryPolicy({ ...host, npm_config_registry: "https://other.invalid/" })).toBeNull();
  expect(hostRegistryPolicy({ npm_config_userconfig: "../project/.npmrc" })).toBeNull();
  for (const value of [
    "http://registry.example",
    "https://registry.example/?secret=x",
    "https://a@registry.example",
    "bad",
  ]) {
    expect(hostRegistryPolicy({ npm_config_registry: value })).toBeNull();
  }
});

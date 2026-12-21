// Adapted from T3 Code. Copyright (c) 2026 T3 Tools Inc. MIT license.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@tabs/contracts";
import { HostProcessEnvironment, HostProcessPlatform } from "@tabs/shared/hostProcess";
import { CommandResolutionCache } from "@tabs/shared/shell";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";
import { HttpClient, HttpClientResponse } from "effect/unstable/http";
import { ChildProcessSpawner } from "effect/unstable/process";

import { installationTargetKey } from "../providerInstallationIdentity.ts";
import { enrichProviderSnapshotWithVersionAdvisory } from "../providerMaintenance.modern.ts";
import { makeClaudeMaintenanceResolution } from "./ClaudeMaintenance.ts";

const snapshot: ServerProvider = {
  instanceId: ProviderInstanceId.make("claude"),
  driver: ProviderDriverKind.make("claudeAgent"),
  enabled: true,
  installed: true,
  version: "2.1.314",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-10-31T00:00:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
};
const releases = "https://downloads.claude.ai/claude-code-releases";
const stable = '{"autoUpdatesChannel":"stable"}';
const latest = '{"autoUpdatesChannel":"latest"}';
const active = { checkLatest: true };

const fixture = Effect.fn("ClaudeMaintenance.fixture")(function* (
  install:
    | "native"
    | "xdg"
    | "npm"
    | "local"
    | "wrapper"
    | "custom"
    | "shadow"
    | "mise"
    | "local-shim"
    | "mise-shim"
    | "mise-wrapper" = "native",
  platform: NodeJS.Platform = "linux",
  searchPath = false,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = yield* fs.makeTempDirectoryScoped();
  const binaryPath =
    install === "local-shim"
      ? path.join(dir, "project/node_modules/.bin/claude")
      : install === "mise-shim"
        ? path.join(dir, "mise/shims/claude")
        : install === "custom" || install === "shadow"
          ? path.join(dir, "bin/claude-api")
          : path.join(dir, ".local/bin", platform === "win32" ? "claude.exe" : "claude");
  const nativeBinary = path.join(dir, ".local/share/claude/versions/2.1.314");
  const target = {
    native: platform === "win32" ? binaryPath : nativeBinary,
    "local-shim": nativeBinary,
    "mise-shim": nativeBinary,
    "mise-wrapper": nativeBinary,
    xdg: path.join(dir, "custom-data/claude/versions/2.1.314"),
    npm: path.join(dir, "lib/node_modules/@anthropic-ai/claude-code/cli.js"),
    local: path.join(dir, "project/node_modules/@anthropic-ai/claude-code/cli.js"),
    wrapper: binaryPath,
    custom: binaryPath,
    shadow: path.join(dir, "other/claude-api"),
    mise: path.join(dir, "mise/shims/claude"),
  }[install];
  const executable = (file: string) =>
    Effect.gen(function* () {
      yield* fs.makeDirectory(path.dirname(file), { recursive: true });
      yield* fs.writeFileString(file, "#!/bin/sh\n");
      yield* fs.chmod(file, 0o755);
    });
  yield* executable(target);
  if (install === "mise-wrapper") {
    yield* fs.writeFileString(target, '#!/bin/sh\nexec mise x claude -- claude "$@"\n');
  }
  if (target !== binaryPath) {
    yield* fs.makeDirectory(path.dirname(binaryPath), { recursive: true });
    yield* fs.symlink(target, binaryPath);
  }
  const hostConfig = path.join(dir, "server-config");
  const accountConfig = path.join(dir, "account-config");
  const programFiles = path.join(dir, "Program Files");
  const managed =
    platform === "linux"
      ? "/etc/claude-code"
      : platform === "darwin"
        ? "/Library/Application Support/ClaudeCode"
        : path.join(programFiles, "ClaudeCode");
  const dropIns = path.join(managed, "managed-settings.d");
  const policy = path.join(managed, "managed-settings.json");
  const settings = path.join(hostConfig, "settings.json");
  const files = new Map<string, string>([[path.join(accountConfig, "settings.json"), stable]]);
  let installationReads = 0;
  const testFs = FileSystem.makeNoop({
    ...fs,
    realPath: (file) => {
      if (file === binaryPath) installationReads++;
      return fs.realPath(file);
    },
    readFileString: (file, ...args) =>
      file === settings || file.startsWith(managed) || file.startsWith(accountConfig)
        ? Effect.succeed(files.get(file) ?? "{}")
        : fs.readFileString(file, ...args),
    readDirectory: (folder) =>
      folder === dropIns
        ? Effect.succeed(
            [...files.keys()]
              .filter((key) => path.dirname(key) === dropIns)
              .map((key) => path.basename(key)),
          )
        : fs.readDirectory(folder),
  });
  const requests: string[] = [];
  const enabled = yield* Ref.make(true);
  const response = yield* Ref.make<() => Response>(() => new Response("2.1.315\n"));
  const received = yield* Deferred.make<void>();
  const client = HttpClient.make((request) =>
    Effect.gen(function* () {
      requests.push(request.url);
      yield* Deferred.succeed(received, undefined);
      return HttpClientResponse.fromWeb(request, (yield* Ref.get(response))());
    }),
  );
  const resolve = yield* makeClaudeMaintenanceResolution(
    {
      binaryPath: searchPath ? "claude" : binaryPath,
      env: {
        PATH: searchPath ? [path.join(dir, "earlier"), path.dirname(binaryPath)].join(":") : "",
        CLAUDE_CONFIG_DIR: accountConfig,
        ANTHROPIC_API_KEY: "private",
        BASH_ENV: "/hook",
      },
    },
    Ref.get(enabled),
  ).pipe(
    Effect.provideService(HttpClient.HttpClient, client),
    Effect.provideService(CommandResolutionCache, new Map()),
    Effect.provideService(FileSystem.FileSystem, testFs),
    Effect.provideService(HostProcessPlatform, platform),
    Effect.provideService(HostProcessEnvironment, {
      PATH: "",
      PROGRAMFILES: programFiles,
      CLAUDE_CONFIG_DIR: hostConfig,
      NODE_OPTIONS: "--import=hook",
      ANTHROPIC_AUTH_TOKEN: "private",
    }),
    Effect.provideService(
      ChildProcessSpawner.ChildProcessSpawner,
      ChildProcessSpawner.make(() => Effect.die("A release lookup must not launch this CLI")),
    ),
  );
  const enrich = Effect.gen(function* () {
    const capabilities = yield* resolve(active);
    const result = yield* enrichProviderSnapshotWithVersionAdvisory(snapshot, capabilities, {
      enableProviderUpdateChecks: yield* Ref.get(enabled),
    }).pipe(Effect.provideService(HttpClient.HttpClient, client));
    return result.versionAdvisory;
  });
  return {
    resolve,
    enrich,
    requests,
    response,
    enabled,
    received,
    executable,
    files,
    policy,
    dropIns,
    settings,
    hostConfig,
    binaryPath,
    dir,
    real: yield* fs.realPath(target),
    installationReads: () => installationReads,
  };
});

it.layer(NodeServices.layer)("Claude maintenance", (it) => {
  it.effect.each([
    { name: "standard", install: "native", platform: "linux" },
    { name: "custom XDG", install: "xdg", platform: "darwin" },
    { name: "Windows executable", install: "native", platform: "win32" },
  ] as const)(
    "uses the configured launcher and only the host settings for a $name install",
    (row) =>
      Effect.gen(function* () {
        const f = yield* fixture(row.install, row.platform);
        const passive = yield* f.resolve();
        expect(passive).toMatchObject({
          commandPath: f.real,
          releaseChannel: "latest",
          requireVerifiedLatestVersion: true,
          latestVersion: null,
          packageName: null,
          update: { lockKey: "claudeAgent-native", executable: f.binaryPath, args: ["update"] },
        });
        expect(passive.update?.env).toEqual({ CLAUDE_CONFIG_DIR: f.hostConfig, PATH: "" });
        expect(f.requests).toEqual([]);
        expect(yield* f.enrich).toMatchObject({
          status: "behind_latest",
          latestVersion: "2.1.315",
          canUpdate: true,
        });
        expect((yield* f.resolve(active)).latestVersion).toBe("2.1.315");
        expect(f.requests).toEqual([`${releases}/latest`]);
        expect(f.installationReads()).toBe(1);
      }),
  );

  it.effect("separates channel caches, installer identities and mandatory fresh checks", () =>
    Effect.gen(function* () {
      const f = yield* fixture();
      const current = yield* f.resolve(active);
      f.files.set(f.settings, '{ // user preference\n"autoUpdatesChannel":"stable", }');
      yield* Ref.set(f.response, () => new Response("2.1.308"));
      const changed = yield* f.resolve();
      expect(changed.releaseChannel).toBe("stable");
      expect(installationTargetKey(changed)).not.toBe(installationTargetKey(current));
      expect(yield* f.enrich).toMatchObject({
        status: "current",
        latestVersion: "2.1.308",
        canUpdate: false,
      });
      f.files.set(f.settings, latest);
      expect((yield* f.resolve(active)).latestVersion).toBe("2.1.315");
      yield* Ref.set(f.response, () => new Response("2.1.316"));
      expect((yield* f.resolve({ fresh: true })).latestVersion).toBe("2.1.316");
      expect(f.installationReads()).toBe(2);
      expect(f.requests).toEqual([
        `${releases}/latest`,
        `${releases}/stable`,
        `${releases}/latest`,
      ]);
    }),
  );

  it.effect.each(["linux", "win32", "darwin"] as const)(
    "honors sorted managed overrides on %s",
    (platform) =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const f = yield* fixture("native", platform);
        f.files.set(f.settings, latest);
        f.files.set(f.policy, stable);
        expect((yield* f.resolve()).releaseChannel).toBe("stable");
        f.files.set(path.join(f.dropIns, "90-release.json"), latest);
        f.files.set(path.join(f.dropIns, "20-first.json"), stable);
        f.files.set(path.join(f.dropIns, ".hidden.json"), stable);
        f.files.set(path.join(f.dropIns, "98-release.json.disabled"), stable);
        f.files.set(path.join(f.dropIns, "99-invalid.json"), '{"autoUpdatesChannel":"../other"}');
        expect((yield* f.resolve(active)).releaseChannel).toBe("latest");
        expect(f.requests).toEqual([`${releases}/latest`]);
      }),
  );

  it.effect(
    "keeps an npm global behind a native-looking symlink on its owning package manager",
    () =>
      Effect.gen(function* () {
        const f = yield* fixture("npm");
        const capability = yield* f.resolve(active);
        expect(capability.update?.lockKey).toMatch(/^npm-global:/);
        expect(capability.update?.executable).toBe("npm");
        expect(capability.update?.args).toContain("@anthropic-ai/claude-code@latest");
        expect(capability.requireVerifiedLatestVersion).toBe(true);
        expect(capability.releaseChannel).toMatch(/^package:npm-global:/);
        expect(capability.latestVersion).toBeNull();
        expect(capability.lookupLatestVersion).toBeDefined();
        expect(f.requests).toEqual([]);
      }),
  );

  it.effect.each([
    "wrapper",
    "custom",
    "shadow",
    "local",
    "mise",
    "local-shim",
    "mise-shim",
    "mise-wrapper",
  ] as const)("keeps %s ownership manual without querying any release feed", (install) =>
    Effect.gen(function* () {
      const f = yield* fixture(install);
      expect((yield* f.resolve()).update).toBeNull();
      const checked = yield* f.resolve({ fresh: true });
      expect(checked.update).toBeNull();
      expect(installationTargetKey(checked)).toBeNull();
      expect(yield* f.enrich).toMatchObject({
        status: "unknown",
        latestVersion: null,
        canUpdate: false,
        updateCommand: null,
      });
      expect(f.requests).toEqual([]);
    }),
  );

  it.effect(
    "sees a newly shadowed PATH command on a forced check even with a populated lookup cache",
    () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const f = yield* fixture("native", "linux", true);
        expect((yield* f.resolve(active)).latestVersion).toBe("2.1.315");
        yield* f.executable(path.join(f.dir, "earlier", "claude"));
        const changed = yield* f.resolve({ fresh: true });
        expect(changed.update).toBeNull();
        expect(f.requests).toEqual([`${releases}/latest`]);
      }),
  );

  it.effect("rechecks the configured launcher before trusting an old native offer", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const f = yield* fixture();
      const original = yield* f.resolve(active);
      const replacement = path.join(f.dir, "other/bin/claude");
      yield* f.executable(replacement);
      yield* fs.remove(f.binaryPath);
      yield* fs.symlink(replacement, f.binaryPath);
      const verified = yield* f.resolve({ fresh: true });
      expect(original.requireVerifiedLatestVersion).toBe(true);
      expect(verified.update).toBeNull();
      expect(verified.commandPath).toBe(yield* fs.realPath(replacement));
      expect(installationTargetKey(verified)).not.toBe(installationTargetKey(original));
      expect(f.requests).toEqual([`${releases}/latest`]);
    }),
  );

  it.effect.each([
    { name: "HTTP failure", body: "2.1.315", status: 503 },
    { name: "invalid response", body: "<html>error</html>", status: 200 },
    { name: "prerelease", body: "2.1.315-beta", status: 200 },
    { name: "extra lines", body: "2.1.315\n2.1.316", status: 200 },
    { name: "oversized body", body: "2.1.315" + " ".repeat(130), status: 200 },
    { name: "unsafe number", body: "2.1.99999999999999999999", status: 200 },
  ])("never falls back to npm after $name", (row) =>
    Effect.gen(function* () {
      const f = yield* fixture();
      yield* Ref.set(f.response, () => new Response(row.body, { status: row.status }));
      expect(yield* f.enrich).toMatchObject({
        status: "unknown",
        latestVersion: null,
        canUpdate: false,
      });
      expect((yield* f.resolve(active)).latestVersion).toBeNull();
      expect(f.requests).toEqual([`${releases}/latest`]);
    }),
  );

  it.effect(
    "does not reuse an offer when fresh verification fails or update checks are disabled",
    () =>
      Effect.gen(function* () {
        const f = yield* fixture();
        expect((yield* f.resolve(active)).latestVersion).toBe("2.1.315");
        yield* Ref.set(f.response, () => new Response("Unavailable", { status: 503 }));
        expect((yield* f.resolve({ fresh: true })).latestVersion).toBeNull();
        expect((yield* f.resolve(active)).latestVersion).toBeNull();
        yield* Ref.set(f.enabled, false);
        expect((yield* f.resolve({ fresh: true })).latestVersion).toBeNull();
        expect(yield* f.enrich).toMatchObject({
          status: "unknown",
          latestVersion: null,
          canUpdate: false,
        });
        expect(f.requests).toEqual([`${releases}/latest`, `${releases}/latest`]);
      }),
  );

  it.effect("rejects an in-flight response after a change in the managed release channel", () =>
    Effect.gen(function* () {
      const f = yield* fixture();
      yield* Ref.set(f.response, () => {
        f.files.set(f.policy, stable);
        return new Response("2.1.320");
      });
      const result = yield* f.resolve({ fresh: true });
      expect(result.releaseChannel).toBe("stable");
      expect(result.latestVersion).toBeNull();
      expect(f.requests).toEqual([`${releases}/latest`]);
    }),
  );

  it.effect("bounds a stalled response body and never starts a disabled check", () =>
    Effect.gen(function* () {
      const f = yield* fixture();
      yield* Ref.set(f.enabled, false);
      expect(yield* f.enrich).toMatchObject({ status: "unknown", canUpdate: false });
      expect(f.requests).toEqual([]);
      yield* Ref.set(f.enabled, true);
      yield* Ref.set(f.response, () => new Response(new ReadableStream()));
      const pending = yield* Effect.forkChild(f.enrich);
      yield* Deferred.await(f.received);
      yield* TestClock.adjust("4 seconds");
      expect(yield* Fiber.join(pending)).toMatchObject({ status: "unknown", canUpdate: false });
      expect(f.requests).toEqual([`${releases}/latest`]);
    }).pipe(Effect.provide(TestClock.layer())),
  );
});

// Ownership cases adapted from T3 Code. Copyright (c) 2026 T3 Tools Inc. MIT license.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ProviderDriverKind } from "@tabs/contracts";
import { HostProcessPlatform } from "@tabs/shared/hostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { HttpClient } from "effect/unstable/http";
import { ChildProcess, ChildProcessSpawner } from "effect/unstable/process";
import {
  followProviderLauncher,
  resolveMiseOwner,
  systemPackageOwner,
} from "./providerLauncherOwner.ts";
import {
  makeProviderMaintenanceCapabilities,
  resolvePackageManagedProviderMaintenance,
  type ProviderMaintenanceResolutionContext as Context,
} from "./providerMaintenance.modern.ts";

const provider = ProviderDriverKind.make("claudeAgent");
const owner = { provider, packageName: "@anthropic-ai/claude-code" };
const win = HostProcessPlatform.defaultValue() === "win32";
const noNetwork = Effect.provideService(
  HttpClient.HttpClient,
  HttpClient.make(() => Effect.die("unexpected request")),
);

const fixture = Effect.fn("launcherOwner.fixture")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs
    .makeTempDirectoryScoped({ prefix: "tabs-launcher-" })
    .pipe(Effect.flatMap((dir) => fs.realPath(dir)));
  const write = Effect.fn("launcherOwner.write")(function* (
    name: string,
    body = "#!/bin/sh\nexit 88\n",
  ) {
    const file = path.join(root, name);
    yield* fs.makeDirectory(path.dirname(file), { recursive: true });
    yield* fs.writeFileString(file, body);
    yield* fs.chmod(file, 0o700);
    return file;
  });
  const context = (
    file: string,
    env: NodeJS.ProcessEnv = {},
    real = file,
    platform: NodeJS.Platform = "darwin",
  ): Context => ({
    binaryPath: "claude",
    resolvedCommandPath: file,
    realCommandPath: real,
    platform,
    env: { HOME: root, PATH: "", ...env },
  });
  const calls: Array<{ file: string; args: ReadonlyArray<string>; env: NodeJS.ProcessEnv }> = [];
  const replies = new Map<string, string>();
  const spawner = ChildProcessSpawner.make((c) => {
    if (!ChildProcess.isStandardCommand(c)) return Effect.die("unexpected pipeline");
    const env = c.options.env ?? {};
    expect(c.options.extendEnv).toBe(false);
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(env.MISE_FOO).toBeUndefined();
    calls.push({ file: c.command, args: c.args, env });
    return Effect.succeed(
      ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(5),
        exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
        isRunning: Effect.succeed(false),
        kill: () => Effect.void,
        unref: Effect.succeed(Effect.void),
        stdin: Sink.drain,
        stdout: Stream.encodeText(Stream.make(replies.get(c.args.join(" ")) ?? "")),
        stderr: Stream.empty,
        all: Stream.empty,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      }),
    );
  });
  return {
    fs,
    path,
    root,
    context,
    write,
    calls,
    replies,
    provide: Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
  };
});

it.layer(NodeServices.layer)("launcher ownership", (it) => {
  it.effect.skipIf(win)(
    "follows system-first Vite+ through Omarchy using custom config roots and a pared-down PATH",
    () =>
      Effect.gen(function* () {
        const f = yield* fixture();
        const first = yield* f.write("custom/vite-plus/bin/claude");
        const second = yield* f.write("omarchy/agent-accounts/bin/claude");
        const last = yield* f.write("real/bin/claude");
        const config = yield* f.write("cfg/vite-plus/config.json", '{"shimMode":"system_first"}');
        const ctx = f.context(first, {
          XDG_DATA_HOME: f.root + "/custom",
          XDG_CONFIG_HOME: f.root + "/cfg",
          PATH: [first, first, second, last].map((p) => f.path.dirname(p)).join(":"),
        });
        const resolved = yield* followProviderLauncher(ctx);
        expect(resolved?.realCommandPath).toBe(last);
        expect(resolved?.env.PATH).toBe(f.path.dirname(last));
        yield* f.fs.writeFileString(config, "{}");
        expect(yield* followProviderLauncher(ctx)).toEqual(ctx);
        yield* f.fs.writeFileString(config, "malformed");
        expect(yield* followProviderLauncher(ctx)).toBeNull();
      }),
  );
  it.effect.skipIf(win)(
    "keeps private Vite+ managers and refuses missing or cyclic destinations",
    () =>
      Effect.gen(function* () {
        const f = yield* fixture();
        const vp = yield* f.write("v/bin/claude");
        const wrapper = yield* f.write("omarchy/agent-accounts/bin/claude");
        const env = {
          VP_HOME: f.root + "/v",
          PATH: [vp, wrapper, vp].map((x) => f.path.dirname(x)).join(":"),
        };
        expect((yield* followProviderLauncher(f.context(vp, env)))?.realCommandPath).toBe(vp);
        yield* f.write("v/config.json", '{"shimMode":"system_first"}');
        expect(yield* followProviderLauncher(f.context(vp, env))).toBeNull();
        expect(yield* followProviderLauncher(f.context(wrapper))).toBeNull();
      }),
  );
  it.effect("leaves immutable stores, MacPorts and WinGet under their original owner", () =>
    Effect.gen(function* () {
      const f = yield* fixture();
      yield* f.write("ports/var/macports/registry/registry.db", "");
      for (const file of [
        "/opt/local/bin/claude",
        "/gnu/store/xyz/bin/claude",
        "/nix/store/xyz/bin/claude",
        "/home/a/.nix-profile/bin/claude",
        "/home/a/.asdf/shims/claude",
        f.root + "/ports/bin/claude",
        String.raw`C:\Users\user\AppData\Local\Microsoft\WinGet\Links\claude.exe`,
      ]) {
        const result = yield* systemPackageOwner(
          owner,
          f.context(file, {}, file, file.startsWith("C:") ? "win32" : "darwin"),
        ).pipe(f.provide);
        expect(result).toMatchObject({ update: null, latestVersion: null });
      }
      expect(
        yield* systemPackageOwner(owner, f.context(f.root + "/ports2/bin/claude")).pipe(f.provide),
      ).toBeNull();
      expect(f.calls).toEqual([]);
    }),
  );
  it.effect.skipIf(win)(
    "offers a manual Chocolatey command and only reads its exact package when asked",
    () =>
      Effect.gen(function* () {
        const f = yield* fixture();
        const choco = yield* f.write("tools/choco");
        const file = f.root + "/c/lib/claude-code/tools/claude.exe";
        const ctx = f.context(
          file,
          { PATH: f.path.dirname(choco), ChocolateyInstall: f.root + "/c" },
          file,
          "win32",
        );
        const result = yield* systemPackageOwner(owner, ctx).pipe(f.provide);
        expect(result?.manualCommand).toBe("choco upgrade claude-code");
        expect(result?.update).toBeNull();
        expect(f.calls).toEqual([]);
        f.replies.set(
          "search claude-code --exact --limit-output",
          "unrelated|9.0.0\nclaude-code|2.1.29\n",
        );
        expect(yield* result!.lookupLatestVersion!().pipe(noNetwork)).toBe("2.1.29");
        expect(f.calls[0]?.file).toBe(choco);
      }),
  );
  it.effect.skipIf(win)(
    "requires the matching global shim and manifest for Windows native npm payloads",
    () =>
      Effect.gen(function* () {
        const f = yield* fixture();
        const payload = yield* f.write(
          "tools/node_modules/" + owner.packageName + "/bin/claude.exe",
        );
        const resolve = resolvePackageManagedProviderMaintenance(
          { provider, npmPackageName: owner.packageName, nativeUpdate: null },
          f.context(payload, {}, payload, "win32"),
        ).pipe(f.provide);
        expect((yield* resolve).update).toBeNull();
        yield* f.write(
          "tools/node_modules/" + owner.packageName + "/package.json",
          JSON.stringify({ name: owner.packageName }),
        );
        expect((yield* resolve).update).toBeNull();
        yield* f.write("tools/claude.cmd", "@echo off");
        expect((yield* resolve).update?.args).toContain(f.root + "/tools");
        expect(f.calls).toEqual([]);
      }),
  );
  for (const entry of [
    "shim",
    "latest",
    "pinned",
    "inactive",
    "wrong backend",
    "shadowed manager",
    "unknown tool",
    "no manager",
    "duplicate",
    "script",
  ] as const) {
    it.effect.skipIf(win)(
      "limits mise upgrades to active unpinned installations (" + entry + ")",
      () =>
        Effect.gen(function* () {
          const f = yield* fixture();
          const manager = yield* f.write("tools/mise");
          const shim = yield* f.write("custom/shims/claude");
          const binary = yield* f.write("custom/installs/claude/2.1.0/bin/claude");
          const script = yield* f.write(
            "tools/claude",
            "#!/bin/sh\nexec mise x claude@2.1.0 -- claude\n",
          );
          const env = {
            PATH: entry === "no manager" ? "" : f.path.dirname(manager),
            MISE_DATA_DIR: f.root + "/custom",
            MISE_FOO: "ignore",
            ANTHROPIC_API_KEY: "private",
          };
          const row = {
            install_path: f.path.dirname(f.path.dirname(binary)),
            requested_version: entry === "pinned" ? "2.1.0" : "latest",
            active: entry !== "inactive",
          };
          const alias = entry === "wrong backend" ? "npm:unrelated" : "npm:" + owner.packageName;
          f.replies.set("which claude", binary);
          f.replies.set(
            "ls --json --installed claude",
            JSON.stringify(entry === "duplicate" ? [row, row] : [row]),
          );
          f.replies.set("ls --json --installed", JSON.stringify({ [alias]: [row] }));
          f.replies.set("latest claude", "v2.1.5");
          const moving = binary.replace("/2.1.0/", "/latest/");
          const context =
            entry === "latest"
              ? f.context(moving, env, binary)
              : entry === "script"
                ? f.context(script, env)
                : f.context(
                    shim,
                    env,
                    entry === "shadowed manager" ? f.root + "/other/mise" : manager,
                  );
          const result = yield* resolveMiseOwner(
            owner,
            entry === "unknown tool" ? undefined : { tool: "claude" },
            context,
          ).pipe(f.provide);
          if (entry !== "latest" && entry !== "shim") {
            expect(result?.update).toBeNull();
            return;
          }
          expect(result?.commandPath).toBe(moving);
          expect(result?.update).toMatchObject({
            executable: manager,
            args: ["upgrade", alias],
            env: { MISE_DATA_DIR: f.root + "/custom" },
          });
          expect(f.calls).toHaveLength(3);
          expect(
            f.calls.every((c) => c.env.MISE_OFFLINE === "1" && c.env.MISE_AUTO_INSTALL === "0"),
          ).toBe(true);
          expect(yield* result!.lookupLatestVersion!().pipe(noNetwork)).toBe("2.1.5");
          expect(f.calls[3]?.env.MISE_OFFLINE).toBeUndefined();
        }),
    );
  }
});
it("quotes smart single quotes and spaces as literal PowerShell arguments", () => {
  const file = "C:\\Tools O’Neil\\it‛s\\cli.exe";
  const result = makeProviderMaintenanceCapabilities({
    ...owner,
    updateExecutable: file,
    updateArgs: ["a'b‘c’d‚e‛f"],
    updateLockKey: "test",
    platform: "win32",
  });
  expect(result.update?.command).toBe("& 'C:\\Tools O’’Neil\\it‛‛s\\cli.exe' 'a''b‘‘c’’d‚‚e‛‛f'");
});

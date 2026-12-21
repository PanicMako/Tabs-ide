import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ProviderInstanceId } from "@tabs/contracts";
import { HostProcessEnvironment, HostProcessPlatform } from "@tabs/shared/hostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import { HttpClient } from "effect/unstable/http";
import { ChildProcessSpawner } from "effect/unstable/process";

import { BackgroundPolicy } from "../../background/BackgroundPolicy.ts";
import * as ServerConfig from "../../config.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as CodexResetCreditCoordinator from "../Layers/codexResetCredit.ts";
import { OpenCodeRuntime, OpenCodeRuntimeError } from "../opencodeRuntime.ts";
import { NoOpProviderEventLoggers, ProviderEventLoggers } from "../ProviderEventLoggers.ts";
import { ProviderRuntimeGeneration } from "../ProviderRuntimeGeneration.ts";
import { ClaudeDriver } from "./ClaudeDriver.ts";
import { CodexDriver } from "./CodexDriver.ts";
import { OpenCodeDriver } from "./OpenCodeDriver.ts";

const windows = HostProcessPlatform.defaultValue() === "win32";
const noSpawn = ChildProcessSpawner.make(() => Effect.die("Unexpected legacy CLI subprocess"));
const layer = Layer.mergeAll(
  ServerConfig.layerTest(process.cwd(), { prefix: "tabs-legacy-maintenance-" }),
  ServerSettings.layerTest({ enableProviderUpdateChecks: false }),
  CodexResetCreditCoordinator.layerTest,
  Layer.mock(BackgroundPolicy)({ shouldRunScopeWork: () => Effect.succeed(false) }),
  Layer.succeed(ProviderEventLoggers, NoOpProviderEventLoggers),
  Layer.succeed(ProviderRuntimeGeneration, "legacy"),
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make(() => Effect.die("Unexpected HTTP request")),
  ),
).pipe(Layer.provideMerge(NodeServices.layer));

const launcher = Effect.fn("LegacyDriverMaintenance.launcher")(function* (name: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped().pipe(Effect.flatMap((dir) => fs.realPath(dir)));
  const binaryPath = path.join(root, "bin", name);
  yield* fs.makeDirectory(path.dirname(binaryPath), { recursive: true });
  const link = (relative: string) =>
    Effect.gen(function* () {
      const target = path.join(root, relative);
      yield* fs.makeDirectory(path.dirname(target), { recursive: true });
      yield* fs.writeFileString(target, "#!/bin/sh\n");
      yield* fs.chmod(target, 0o755);
      yield* fs.remove(binaryPath, { force: true });
      yield* fs.symlink(target, binaryPath);
      return target;
    });
  const input = {
    instanceId: ProviderInstanceId.make("legacy-" + name),
    displayName: undefined,
    environment: [
      { name: "PATH", value: path.dirname(binaryPath), sensitive: false },
      { name: "XDG_DATA_HOME", value: root, sensitive: false },
      { name: "OPENCODE_AUTH_CONTENT", value: "{}", sensitive: false },
      { name: "OPENCODE_API_KEY", value: "", sensitive: false },
    ],
  };
  return { input, root, binaryPath, link, homePath: path.join(root, "account") };
});

const makeOpenCode = Effect.fn("LegacyDriverMaintenance.openCode")(function* (
  enabled: boolean,
  serverUrl = "",
) {
  const f = yield* launcher("opencode");
  const v1 = yield* f.link("lib/node_modules/opencode-ai/bin/opencode");
  const version = yield* Ref.make("1.18.32");
  const calls: string[] = [];
  const instance = yield* OpenCodeDriver.create({
    ...f.input,
    enabled,
    config: { ...OpenCodeDriver.defaultConfig(), binaryPath: f.binaryPath, serverUrl },
  }).pipe(
    Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, noSpawn),
    Effect.provide(
      Layer.mock(OpenCodeRuntime)({
        createOpenCodeSdkClient: () => {
          throw new Error("Maintenance must never start an OpenCode SDK client");
        },
        runOpenCodeCommand: ({ binaryPath, args }) =>
          Effect.gen(function* () {
            expect(args).toEqual(["--version"]);
            calls.push(binaryPath);
            return { stdout: yield* Ref.get(version), stderr: "", code: 0 };
          }),
        connectToOpenCodeServer: () =>
          Effect.fail(
            new OpenCodeRuntimeError({
              operation: "connect",
              detail: "No server for this fixture",
            }),
          ),
      }),
    ),
  );
  return { ...f, v1, version, calls, resolve: instance.snapshot.resolveMaintenance };
});

it.layer(layer)("legacy driver maintenance", (it) => {
  it.effect.skipIf(windows)("rechecks Codex's owner after its launcher moves", () =>
    Effect.gen(function* () {
      const f = yield* launcher("codex");
      const target = yield* f.link("shared/packages/standalone/bin/codex");
      const instance = yield* CodexDriver.create({
        ...f.input,
        enabled: false,
        config: { ...CodexDriver.defaultConfig(), binaryPath: f.binaryPath, homePath: f.homePath },
      }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, noSpawn));
      const resolve = instance.snapshot.resolveMaintenance;
      const installed = yield* resolve();
      expect(installed).toMatchObject({
        commandPath: target,
        releaseChannel: "latest",
        requireVerifiedLatestVersion: true,
        update: { lockKey: "codex-native", env: { CODEX_HOME: f.root + "/shared" } },
      });
      expect(installed.lookupLatestVersion).toBeDefined();
      yield* f.link("unknown/codex");
      expect((yield* resolve()).commandPath).toBe(target);
      expect((yield* resolve({ fresh: true })).update).toBeNull();
      expect((yield* resolve()).update).toBeNull();
    }).pipe(Effect.scoped),
  );

  it.effect.skipIf(windows)("checks the host's Claude policy and follows a changed launcher", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const f = yield* launcher("claude");
      const target = yield* f.link(".local/share/claude/versions/2.1.312");
      yield* fs.writeFileString(f.root + "/settings.json", '{"autoUpdatesChannel":"stable"}');
      const instance = yield* ClaudeDriver.create({
        ...f.input,
        enabled: false,
        config: { ...ClaudeDriver.defaultConfig(), binaryPath: f.binaryPath, homePath: f.homePath },
      }).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, noSpawn),
        Effect.provideService(HostProcessEnvironment, { CLAUDE_CONFIG_DIR: f.root }),
        Effect.provideService(HostProcessPlatform, "linux"),
        Effect.provideService(
          FileSystem.FileSystem,
          FileSystem.makeNoop({
            ...fs,
            readDirectory: (dir) =>
              dir.startsWith("/etc/claude-code/") ? Effect.succeed([]) : fs.readDirectory(dir),
            readFileString: (file, ...rest) =>
              file.startsWith("/etc/claude-code/")
                ? Effect.succeed("{}")
                : fs.readFileString(file, ...rest),
          }),
        ),
      );
      const resolve = instance.snapshot.resolveMaintenance;
      expect(yield* resolve({ fresh: true })).toMatchObject({
        commandPath: target,
        releaseChannel: "stable",
        latestVersion: null,
        update: { lockKey: "claudeAgent-native", env: { CLAUDE_CONFIG_DIR: f.root } },
      });
      yield* f.link("unknown/claude");
      expect((yield* resolve({ fresh: true })).update).toBeNull();
    }).pipe(Effect.scoped),
  );

  it.effect.skipIf(windows)(
    "switches OpenCode package only after the binary and version agree",
    () =>
      Effect.gen(function* () {
        const f = yield* makeOpenCode(true);
        const v1 = yield* f.resolve({ fresh: true });
        expect(v1.commandPath).toBe(f.v1);
        expect(v1.update?.args.at(-1)).toBe("opencode-ai@latest");
        yield* Ref.set(f.version, "opencode v2.0.18");
        expect((yield* f.resolve({ fresh: true })).update).toBeNull();
        const target = yield* f.link("lib/node_modules/@opencode/cli/bin/opencode");
        const v2 = yield* f.resolve({ fresh: true });
        expect(v2.commandPath).toBe(target);
        expect(v2.update?.args.at(-1)).toBe("@opencode/cli@latest");
        yield* Ref.set(f.version, "unreadable");
        expect((yield* f.resolve({ fresh: true })).update).toBeNull();
        expect(new Set(f.calls)).toEqual(new Set([f.binaryPath]));
      }).pipe(Effect.scoped),
  );

  for (const mode of ["disabled", "remote"] as const) {
    it.effect.skipIf(windows)("skips local OpenCode maintenance when " + mode, () =>
      Effect.gen(function* () {
        const f = yield* makeOpenCode(
          mode === "remote",
          mode === "remote" ? "https://example.invalid" : "",
        );
        expect((yield* f.resolve()).update).toBeNull();
        expect((yield* f.resolve({ fresh: true })).update).toBeNull();
        expect(f.calls).toEqual([]);
      }).pipe(Effect.scoped),
    );
  }
});

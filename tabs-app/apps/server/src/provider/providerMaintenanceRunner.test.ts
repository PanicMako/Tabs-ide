import { afterEach, describe, it, assert } from "@effect/vitest";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderInstallState,
  type ServerProvider,
  type ServerProviderUpdateState,
} from "@tabs/contracts";
import { ServerProviderUpdateError } from "@tabs/contracts";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { HttpClient, HttpClientResponse } from "effect/unstable/http";
import { ChildProcessSpawner } from "effect/unstable/process";

import { HostProcessEnvironment } from "@tabs/shared/hostProcess";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import * as FileSystem from "effect/FileSystem";
import * as TestClock from "effect/testing/TestClock";
import { ProviderRegistry } from "./ProviderRegistry.ts";
import { ProviderInstanceRegistry } from "./ProviderInstanceRegistry.ts";
import type { ProviderInstance } from "./ProviderDriver.ts";
import { ManagedPolicy } from "../policy/ManagedPolicy.ts";
import { ProviderMaintenanceLockDirectory } from "./providerMaintenanceCommandCoordinator.ts";
import { installationTargetKey } from "./providerInstallationIdentity.ts";
import { layerTest as settingsLayer, ServerSettingsService } from "../serverSettings.ts";
import { providerAccountVersions } from "./ProviderAccountEdit.ts";
import * as Auto from "./ProviderAutoUpdate.ts";
import { compareMuseVersions } from "./muse/maintenance.ts";
import * as Gate from "./ProviderInstallationGate.ts";
type ProviderRegistryShape = ProviderRegistry["Service"];
import * as ProviderMaintenanceRunner from "./providerMaintenanceRunner";
import { AntigravityInstallation } from "./AntigravityInstallation";
import {
  clearLatestProviderVersionCacheForTests,
  resolveLatestProviderVersion,
  makeProviderMaintenanceCapabilities,
  type ProviderMaintenanceCapabilities,
} from "./providerMaintenance";
const isServerProviderUpdateError = Schema.is(ServerProviderUpdateError);

const CODEX_DRIVER = "codex" as ProviderDriverKind;
const CURSOR_DRIVER = "cursor" as ProviderDriverKind;
const OPENCODE_DRIVER = "opencode" as ProviderDriverKind;
const CODEX_INSTANCE_ID = "codex" as ProviderInstanceId;
const CURSOR_INSTANCE_ID = "cursor" as ProviderInstanceId;
const OPENCODE_INSTANCE_ID = "opencode" as ProviderInstanceId;
const encoder = new TextEncoder();

afterEach(() => {
  clearLatestProviderVersionCacheForTests();
});

function lifecycleFor(provider: ProviderDriverKind): ProviderMaintenanceCapabilities {
  if (provider === CURSOR_DRIVER) {
    return makeProviderMaintenanceCapabilities({
      provider,
      packageName: null,
      updateExecutable: "agent",
      updateArgs: ["update"],
      updateLockKey: "cursor-agent",
    });
  }
  return makeProviderMaintenanceCapabilities({
    provider,
    packageName: provider === OPENCODE_DRIVER ? "opencode-ai" : "@openai/codex",
    updateExecutable: "npm",
    updateArgs:
      provider === OPENCODE_DRIVER
        ? ["install", "-g", "opencode-ai@latest"]
        : ["install", "-g", "@openai/codex@latest"],
    updateLockKey: "npm-global",
  });
}

const baseProvider: ServerProvider = {
  instanceId: CODEX_INSTANCE_ID,
  driver: CODEX_DRIVER,
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-04-10T00:00:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
};

const baseCursorProvider: ServerProvider = {
  ...baseProvider,
  instanceId: CURSOR_INSTANCE_ID,
  driver: CURSOR_DRIVER,
};

const baseOpenCodeProvider: ServerProvider = {
  ...baseProvider,
  instanceId: OPENCODE_INSTANCE_ID,
  driver: OPENCODE_DRIVER,
};

const latestVersionHttpClient = (version: string) =>
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) =>
      Effect.succeed(
        HttpClientResponse.fromWeb(
          request,
          Response.json({ version }, { headers: { "content-type": "application/json" } }),
        ),
      ),
    ),
  );

function mockHandle(result: {
  readonly stdout?: string;
  readonly stderr?: string;
  readonly code?: number;
  readonly exitCode?: Effect.Effect<ChildProcessSpawner.ExitCode>;
}) {
  return ChildProcessSpawner.makeHandle({
    pid: ChildProcessSpawner.ProcessId(1),
    exitCode: result.exitCode ?? Effect.succeed(ChildProcessSpawner.ExitCode(result.code ?? 0)),
    isRunning: Effect.succeed(false),
    kill: () => Effect.void,
    unref: Effect.succeed(Effect.void),
    stdin: Sink.drain,
    stdout: Stream.make(encoder.encode(result.stdout ?? "")),
    stderr: Stream.make(encoder.encode(result.stderr ?? "")),
    all: Stream.empty,
    getInputFd: () => Sink.drain,
    getOutputFd: () => Stream.empty,
  });
}

function mockSpawnerLayer(
  handler: (
    command: string,
    args: ReadonlyArray<string>,
    env?: Readonly<Record<string, string>>,
  ) => {
    readonly stdout?: string;
    readonly stderr?: string;
    readonly code?: number;
    readonly exitCode?: Effect.Effect<ChildProcessSpawner.ExitCode>;
  },
) {
  return Layer.succeed(
    ChildProcessSpawner.ChildProcessSpawner,
    ChildProcessSpawner.make((command) => {
      const childProcess = command as unknown as {
        readonly command: string;
        readonly args: ReadonlyArray<string>;
        readonly options: {
          readonly env?: Readonly<Record<string, string>>;
          readonly stdin?: string;
          readonly extendEnv?: boolean;
        };
      };
      assert.equal(childProcess.options.stdin, "ignore");
      assert.strictEqual(childProcess.options.extendEnv, false);
      return Effect.succeed(
        mockHandle(handler(childProcess.command, childProcess.args, childProcess.options.env)),
      );
    }),
  );
}

function makeRegistry(
  initialProviders: ServerProvider | ReadonlyArray<ServerProvider> = baseProvider,
) {
  return Effect.gen(function* () {
    const providersRef = yield* Ref.make<ReadonlyArray<ServerProvider>>(
      Array.isArray(initialProviders) ? initialProviders : [initialProviders],
    );
    const updateStatesRef = yield* Ref.make<ReadonlyArray<ServerProviderUpdateState>>([]);

    const setProviderMaintenanceActionState = Effect.fn(
      "providerMaintenanceRunner.test.setProviderMaintenanceActionState",
    )(function* (input: {
      readonly instanceId: ProviderInstanceId;
      readonly action: "update";
      readonly state: ServerProviderUpdateState | null;
    }) {
      const updateState = input.state;
      if (updateState) {
        yield* Ref.update(updateStatesRef, (states) => [...states, updateState]);
      }
      return yield* Ref.updateAndGet(providersRef, (providers) =>
        providers.map((candidate) => {
          if (candidate.instanceId !== input.instanceId) {
            return candidate;
          }
          if (!updateState) {
            const { updateState: _updateState, ...providerWithoutUpdateState } = candidate;
            return providerWithoutUpdateState;
          }
          return {
            ...candidate,
            updateState,
          };
        }),
      );
    });

    const registry: ProviderRegistryShape = {
      getProviders: Ref.get(providersRef),
      refresh: () => Ref.get(providersRef),
      refreshInstance: () => Ref.get(providersRef),
      refreshWorkspaceSnapshot: () => Ref.get(providersRef),
      getProviderMaintenanceCapabilitiesForInstance: (_instanceId, provider) =>
        Effect.succeed(lifecycleFor(provider)),
      setProviderMaintenanceActionState,
      streamChanges: Stream.empty,
    };

    return {
      registry,
      providersRef,
      updateStatesRef,
    };
  });
}

const makeTestRunner = (registry: ProviderRegistryShape) =>
  Effect.gen(function* () {
    const directory = yield* Effect.flatMap(FileSystem.FileSystem, (fs) =>
      fs.makeTempDirectoryScoped({ prefix: "tabs-test-maintenance-" }),
    ).pipe(Effect.provide(NodeFileSystem.layer));
    return yield* ProviderMaintenanceRunner.make().pipe(
      Effect.provide(NodeFileSystem.layer),
      Effect.provideService(ProviderRegistry, registry),
      Effect.provideService(ProviderMaintenanceLockDirectory, directory),
    );
  });

const managedState = (
  operationId: string,
  phase: ProviderInstallState["phase"],
): ProviderInstallState => ({
  driver: ProviderDriverKind.make("antigravity"),
  operationId,
  phase,
  downloadedBytes: 0,
  totalBytes: null,
  version: "1.0.0",
  installedVersion: phase === "succeeded" ? "1.0.0" : null,
  canRemove: false,
  message: null,
});

describe("providerMaintenanceRunner", () => {
  it.effect("waits for managed Antigravity installation to finish before reporting success", () => {
    let completed = false;
    return Effect.gen(function* () {
      const provider = {
        ...baseProvider,
        driver: ProviderDriverKind.make("antigravity"),
        instanceId: ProviderInstanceId.make("antigravity"),
      };
      const { registry } = yield* makeRegistry(provider);
      const updater = yield* makeTestRunner(registry);
      const result = yield* updater.installProvider(provider.driver);
      assert.isTrue(completed);
      assert.strictEqual(result.providers[0]?.updateState?.status, "succeeded");
    }).pipe(
      Effect.provideService(AntigravityInstallation, {
        start: Effect.succeed(managedState("managed", "downloading")),
        changes: Stream.fromEffect(
          Effect.sync(() => {
            completed = true;
            return managedState("managed", "succeeded");
          }),
        ),
      } as unknown as AntigravityInstallation["Service"]),
      Effect.provide(
        Layer.mergeAll(
          latestVersionHttpClient("1.0.0"),
          mockSpawnerLayer(() => {
            throw new Error("Managed installation must not invoke a shell installer");
          }),
        ),
      ),
    );
  });

  it.effect("does not report a replacement installation as success", () =>
    Effect.gen(function* () {
      const provider = {
        ...baseProvider,
        driver: ProviderDriverKind.make("antigravity"),
        instanceId: ProviderInstanceId.make("antigravity"),
      };
      const { registry } = yield* makeRegistry(provider);
      const updater = yield* makeTestRunner(registry);
      const result = yield* updater.installProvider(provider.driver);
      assert.equal(result.providers[0]?.updateState?.status, "failed");
      assert.include(result.providers[0]?.updateState?.message ?? "", "replaced");
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          Layer.mock(AntigravityInstallation)({
            managedDirectory: "/unused-managed-runtime",
            start: Effect.succeed(managedState("first", "downloading")),
            changes: Stream.succeed(managedState("second", "succeeded")),
          }),
          latestVersionHttpClient("1.0.0"),
          mockSpawnerLayer(() => {
            throw new Error("Unexpected shell");
          }),
        ),
      ),
    ),
  );

  it.effect("runs the allowlisted provider update command and records success", () => {
    const calls: Array<{ command: string; args: ReadonlyArray<string> }> = [];
    return Effect.gen(function* () {
      const { registry, updateStatesRef } = yield* makeRegistry(baseCursorProvider);
      const updater = yield* makeTestRunner(registry);

      const result = yield* updater.updateProvider(CURSOR_DRIVER);
      assert.deepStrictEqual(calls, [
        {
          command: "agent",
          args: ["update"],
        },
      ]);
      assert.strictEqual(result.providers[0]?.updateState?.status, "succeeded");
      assert.deepStrictEqual(
        (yield* Ref.get(updateStatesRef)).map((state) => state.status),
        ["queued", "running", "running", "running", "succeeded"],
      );
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          latestVersionHttpClient("1.14.19"),
          mockSpawnerLayer((command, args) => {
            calls.push({ command, args });
            return { stdout: "updated" };
          }),
        ),
      ),
    );
  });

  it.effect("runs the server-owned install command and records success", () => {
    const calls: Array<{ command: string; args: ReadonlyArray<string> }> = [];
    return Effect.gen(function* () {
      const { registry, updateStatesRef } = yield* makeRegistry({
        ...baseProvider,
        installed: false,
      });
      // After the install command runs, the registry refresh detects the CLI.
      const installer = yield* makeTestRunner({
        ...registry,
        refreshInstance: () => Effect.succeed([baseProvider]),
      });

      const result = yield* installer.installProvider(CODEX_DRIVER);
      assert.deepStrictEqual(calls, [
        {
          command: "npm",
          args: ["install", "-g", "@openai/codex"],
        },
      ]);
      assert.strictEqual(result.providers[0]?.updateState?.status, "succeeded");
      assert.deepStrictEqual(
        (yield* Ref.get(updateStatesRef)).map((state) => state.status),
        ["queued", "running", "succeeded"],
      );
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          latestVersionHttpClient("1.14.19"),
          mockSpawnerLayer((command, args) => {
            calls.push({ command, args });
            return { stdout: "added 1 package" };
          }),
        ),
      ),
    );
  });

  it.effect("records a failed install when the command exits non-zero", () => {
    return Effect.gen(function* () {
      const { registry } = yield* makeRegistry({
        ...baseProvider,
        installed: false,
      });
      const installer = yield* makeTestRunner(registry);

      const result = yield* installer.installProvider(CODEX_DRIVER);
      assert.strictEqual(result.providers[0]?.updateState?.status, "failed");
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          latestVersionHttpClient("1.14.19"),
          mockSpawnerLayer(() => ({ stderr: "npm ERR! network", code: 1 })),
        ),
      ),
    );
  });

  it.effect("uses the resolved provider capabilities when choosing the update executable", () => {
    const calls: Array<{ command: string; args: ReadonlyArray<string> }> = [];
    return Effect.gen(function* () {
      const { registry } = yield* makeRegistry({
        ...baseProvider,
        versionAdvisory: {
          status: "behind_latest",
          currentVersion: "2.0.14",
          latestVersion: "2.1.123",
          updateCommand: "bun i -g @anthropic-ai/claude-code@latest",
          canUpdate: true,
          checkedAt: "2026-04-30T12:00:00.000Z",
          message: "Update available.",
        },
      });
      const updater = yield* makeTestRunner({
        ...registry,
        getProviderMaintenanceCapabilitiesForInstance: () =>
          Effect.succeed(
            makeProviderMaintenanceCapabilities({
              provider: CODEX_DRIVER,
              packageName: "@openai/codex",
              updateExecutable: "bun",
              updateArgs: ["i", "-g", "@openai/codex@latest"],
              updateLockKey: "bun-global",
            }),
          ),
      });

      yield* updater.updateProvider(CODEX_DRIVER);
      assert.deepStrictEqual(calls, [
        {
          command: "bun",
          args: ["i", "-g", "@openai/codex@latest"],
        },
      ]);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          latestVersionHttpClient("1.14.19"),
          mockSpawnerLayer((command, args) => {
            calls.push({ command, args });
            return { stdout: "updated" };
          }),
        ),
      ),
    );
  });

  it.effect(
    "runs update commands through Effect ChildProcess when no test runner is injected",
    () => {
      const calls: Array<{ command: string; args: ReadonlyArray<string> }> = [];
      return Effect.gen(function* () {
        const { registry } = yield* makeRegistry(baseProvider);
        const runner = yield* makeTestRunner(registry);

        const result = yield* runner.updateProvider(CODEX_DRIVER);

        assert.deepStrictEqual(calls, [
          {
            command: "npm",
            args: ["install", "-g", "@openai/codex@latest"],
          },
        ]);
        assert.strictEqual(result.providers[0]?.updateState?.status, "succeeded");
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            latestVersionHttpClient("1.14.19"),
            mockSpawnerLayer((command, args) => {
              calls.push({ command, args });
              return { stdout: "updated" };
            }),
          ),
        ),
      );
    },
  );

  it.effect("updates a single provider instance without touching sibling instances", () => {
    const calls: Array<{ command: string; args: ReadonlyArray<string> }> = [];
    return Effect.gen(function* () {
      const personalInstanceId = "codex_personal" as ProviderInstanceId;
      const workInstanceId = "codex_work" as ProviderInstanceId;
      const refreshedInstanceIds: Array<ProviderInstanceId> = [];
      const { registry } = yield* makeRegistry([
        {
          ...baseProvider,
          instanceId: personalInstanceId,
          version: "0.124.0-alpha.3",
        },
        {
          ...baseProvider,
          instanceId: workInstanceId,
          version: "0.124.0-alpha.3",
        },
      ]);
      const updater = yield* makeTestRunner({
        ...registry,
        getProviderMaintenanceCapabilitiesForInstance: (instanceId, provider) =>
          Effect.succeed({
            commandPath: "/bin/" + instanceId,
            ...makeProviderMaintenanceCapabilities({
              provider,
              packageName: "@openai/codex-instance-test",
              updateExecutable: "vp",
              updateArgs: ["i", "-g", "@openai/codex"],
              updateLockKey: "vite-plus-global",
              updateEnv: { CODEX_HOME: "/selected/shared-home" },
            }),
          }),
        refreshInstance: (instanceId) =>
          registry.refreshInstance(instanceId).pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                refreshedInstanceIds.push(instanceId);
              }),
            ),
          ),
      });

      const result = yield* updater.updateProvider({
        provider: CODEX_DRIVER,
        instanceId: personalInstanceId,
      });

      assert.deepStrictEqual(calls, [
        {
          command: "vp",
          args: ["i", "-g", "@openai/codex"],
        },
      ]);
      assert.deepStrictEqual(refreshedInstanceIds, [personalInstanceId]);
      assert.strictEqual(result.providers[0]?.instanceId, personalInstanceId);
      assert.strictEqual(result.providers[0]?.updateState?.status, "succeeded");
      assert.strictEqual(result.providers[1]?.instanceId, workInstanceId);
      assert.strictEqual(result.providers[1]?.updateState, undefined);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          latestVersionHttpClient("0.124.0-alpha.3"),
          mockSpawnerLayer((command, args, env) => {
            assert.strictEqual(env?.CODEX_HOME, "/selected/shared-home");
            calls.push({ command, args });
            return { stdout: "updated" };
          }),
        ),
      ),
    );
  });

  it.effect("records command failure output in provider update state", () =>
    Effect.gen(function* () {
      const { registry } = yield* makeRegistry();
      const updater = yield* makeTestRunner(registry);

      const result = yield* updater.updateProvider(CODEX_DRIVER);
      const updateState = result.providers[0]?.updateState;

      assert.strictEqual(updateState?.status, "failed");
      assert.strictEqual(updateState?.message, "Update command exited with code 1.");
      assert.include(updateState?.output ?? "", "permission denied");
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          latestVersionHttpClient("1.14.19"),
          mockSpawnerLayer(() => ({ stderr: "permission denied", code: 1 })),
        ),
      ),
    ),
  );

  it.effect(
    "marks successful commands as unchanged when the refreshed provider is still outdated",
    () =>
      Effect.gen(function* () {
        const { registry } = yield* makeRegistry({
          ...baseProvider,
          installed: true,
          version: "0.1.0",
        });
        const updater = yield* makeTestRunner(registry);

        const result = yield* updater.updateProvider(CODEX_DRIVER);

        assert.strictEqual(result.providers[0]?.updateState?.status, "unchanged");
        assert.include(result.providers[0]?.updateState?.message ?? "", "still detects");
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            latestVersionHttpClient("9.9.9"),
            mockSpawnerLayer(() => ({ stdout: "updated" })),
          ),
        ),
      ),
  );

  it.effect("prevents concurrent updates for the same provider", () => {
    const startedLatch: { resolve: () => void } = { resolve: () => {} };
    const releaseLatch: { resolve: () => void } = { resolve: () => {} };
    const started = new Promise<void>((resolve) => {
      startedLatch.resolve = resolve;
    });
    const release = new Promise<void>((resolve) => {
      releaseLatch.resolve = resolve;
    });
    return Effect.gen(function* () {
      const { registry } = yield* makeRegistry();
      const updater = yield* makeTestRunner(registry);

      const first = yield* updater.updateProvider(CODEX_DRIVER).pipe(Effect.forkScoped);
      yield* Effect.promise(() => started);

      const second = yield* updater.updateProvider(CODEX_DRIVER).pipe(Effect.exit);
      assert.strictEqual(Exit.isFailure(second), true);
      if (Exit.isFailure(second)) {
        const error = Cause.squash(second.cause);
        assert.strictEqual(isServerProviderUpdateError(error), true);
        if (isServerProviderUpdateError(error)) {
          assert.include(error.reason, "already running");
        }
      }

      releaseLatch.resolve();
      yield* Fiber.join(first);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          latestVersionHttpClient("1.14.19"),
          mockSpawnerLayer(() => {
            startedLatch.resolve();
            return {
              stdout: "updated",
              exitCode: Effect.promise(() => release).pipe(
                Effect.as(ChildProcessSpawner.ExitCode(0)),
              ),
            };
          }),
        ),
      ),
    );
  });

  it.effect("serializes different providers that share the same update lock key", () => {
    const firstStartedLatch: { resolve: () => void } = { resolve: () => {} };
    const releaseFirstLatch: { resolve: () => void } = { resolve: () => {} };
    const firstStarted = new Promise<void>((resolve) => {
      firstStartedLatch.resolve = resolve;
    });
    const releaseFirst = new Promise<void>((resolve) => {
      releaseFirstLatch.resolve = resolve;
    });
    const calls: Array<string> = [];
    return Effect.gen(function* () {
      const { registry } = yield* makeRegistry([baseProvider, baseOpenCodeProvider]);
      const updater = yield* makeTestRunner({
        ...registry,
        getProviderMaintenanceCapabilitiesForInstance: (_instanceId, provider) =>
          Effect.succeed(
            makeProviderMaintenanceCapabilities({
              provider,
              packageName: provider === OPENCODE_DRIVER ? "opencode-ai" : "@openai/codex",
              updateExecutable: "npm",
              updateArgs:
                provider === OPENCODE_DRIVER
                  ? ["install", "-g", "opencode-ai@latest"]
                  : ["install", "-g", "@openai/codex@latest"],
              updateLockKey: "npm-global",
            }),
          ),
      });

      const first = yield* updater.updateProvider(CODEX_DRIVER).pipe(Effect.forkScoped);
      yield* Effect.promise(() => firstStarted);

      const second = yield* updater.updateProvider(OPENCODE_DRIVER).pipe(Effect.forkScoped);
      let providersWhileQueued: ReadonlyArray<ServerProvider> = [];
      for (let attempt = 0; attempt < 20; attempt += 1) {
        providersWhileQueued = yield* registry.getProviders;
        const queuedStatus = providersWhileQueued.find(
          (provider) => provider.instanceId === OPENCODE_INSTANCE_ID,
        )?.updateState?.status;
        if (queuedStatus === "queued") {
          break;
        }
        yield* Effect.yieldNow;
      }
      assert.deepStrictEqual(calls, ["install -g @openai/codex@latest"]);
      assert.strictEqual(
        providersWhileQueued.find((provider) => provider.instanceId === OPENCODE_INSTANCE_ID)
          ?.updateState?.status,
        "queued",
      );

      releaseFirstLatch.resolve();
      yield* Fiber.join(first);
      yield* Fiber.join(second);
      assert.deepStrictEqual(calls, [
        "install -g @openai/codex@latest",
        "install -g opencode-ai@latest",
      ]);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          latestVersionHttpClient("1.14.19"),
          mockSpawnerLayer((_command, args) => {
            calls.push(args.join(" "));
            if (calls.length === 1) {
              firstStartedLatch.resolve();
              return {
                stdout: "updated",
                exitCode: Effect.promise(() => releaseFirst).pipe(
                  Effect.as(ChildProcessSpawner.ExitCode(0)),
                ),
              };
            }
            return { stdout: "updated" };
          }),
        ),
      ),
    );
  });

  it.effect("accepts arbitrary driver-provided update lock keys", () => {
    const calls: Array<string> = [];
    return Effect.gen(function* () {
      const { registry } = yield* makeRegistry(baseProvider);
      const updater = yield* makeTestRunner({
        ...registry,
        getProviderMaintenanceCapabilitiesForInstance: (_instanceId, provider) =>
          Effect.succeed(
            makeProviderMaintenanceCapabilities({
              provider,
              packageName: "@openai/codex",
              updateExecutable: "npm",
              updateArgs: ["install", "-g", "@openai/codex@latest"],
              updateLockKey: "unknown-lock-key",
            }),
          ),
      });

      const result = yield* updater.updateProvider(CODEX_DRIVER);
      assert.strictEqual(result.providers[0]?.updateState?.status, "succeeded");
      assert.deepStrictEqual(calls, ["install -g @openai/codex@latest"]);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          latestVersionHttpClient("1.14.19"),
          mockSpawnerLayer((_command, args) => {
            calls.push(args.join(" "));
            return { stdout: "updated" };
          }),
        ),
      ),
    );
  });

  it.effect("keeps a queued update alive when the requesting client disconnects", () =>
    Effect.gen(function* () {
      const { registry } = yield* makeRegistry(baseProvider);
      const done = yield* Deferred.make<void>();
      let blockQueuedState = true;
      const queuedStateWrittenLatch: { resolve: () => void } = { resolve: () => {} };
      const releaseQueuedStateLatch: { resolve: () => void } = { resolve: () => {} };
      const queuedStateWritten = new Promise<void>((resolve) => {
        queuedStateWrittenLatch.resolve = resolve;
      });
      const releaseQueuedState = new Promise<void>((resolve) => {
        releaseQueuedStateLatch.resolve = resolve;
      });

      const updater = yield* makeTestRunner({
        ...registry,
        setProviderMaintenanceActionState: Effect.fn(
          "providerMaintenanceRunner.test.blockQueuedState",
        )(function* (input) {
          const providers = yield* registry.setProviderMaintenanceActionState(input);
          if (input.state?.status === "succeeded") yield* Deferred.succeed(done, undefined);
          if (input.state?.status === "queued" && blockQueuedState) {
            queuedStateWrittenLatch.resolve();
            yield* Effect.promise(() => releaseQueuedState);
          }
          return providers;
        }),
      });

      const first = yield* updater.updateProvider(CODEX_DRIVER).pipe(Effect.forkScoped);
      yield* Effect.promise(() => queuedStateWritten);
      blockQueuedState = false;

      yield* Fiber.interrupt(first);
      const duplicate = yield* updater.updateProvider(CODEX_DRIVER).pipe(Effect.flip);
      assert.include(duplicate.reason, "already running");
      releaseQueuedStateLatch.resolve();
      yield* Deferred.await(done);
      const complete = yield* registry.getProviders;
      assert.strictEqual(complete[0]?.updateState?.status, "succeeded");
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          latestVersionHttpClient("1.14.19"),
          mockSpawnerLayer(() => ({ stdout: "updated" })),
        ),
      ),
    ),
  );
});

const owned = {
  ...makeProviderMaintenanceCapabilities({
    provider: CODEX_DRIVER,
    packageName: "@openai/codex",
    updateExecutable: "bun",
    updateArgs: ["i", "-g", "@openai/codex@latest"],
    updateLockKey: "bun-global",
    updateEnv: {
      PATH: "/sample/bin",
      CODEX_HOME: "/sample",
      OPENAI_API_KEY: "private",
      NODE_OPTIONS: "unsafe",
      APPIMAGE: "/app",
    },
  }),
  commandPath: "/sample/.bun/bin/codex",
};
const advised = (version: string): ServerProvider => ({
  ...baseProvider,
  version: "0.161.0",
  versionAdvisory: {
    status: "behind_latest",
    currentVersion: "0.161.0",
    latestVersion: version,
    canUpdate: true,
    checkedAt: null,
    message: null,
    updateCommand: owned.update!.command,
  },
});

describe("manual release checks", () => {
  const makeCheck = Effect.fnUntraced(function* (
    providers: ReadonlyArray<ServerProvider>,
    resolve: ProviderRegistryShape["getProviderMaintenanceCapabilitiesForInstance"],
  ) {
    const { registry, providersRef, updateStatesRef } = yield* makeRegistry(providers);
    const owners = new Map(
      providers.map((p) => [
        p.instanceId,
        { instanceId: p.instanceId, driverKind: p.driver, enabled: p.enabled } as ProviderInstance,
      ]),
    );
    const denied = new Set<ProviderInstanceId>();
    const unexpected: string[] = [];
    const runner = yield* makeTestRunner({
      ...registry,
      refreshInstance: () => {
        unexpected.push("health probe");
        return registry.getProviders;
      },
      getProviderMaintenanceCapabilitiesForInstance: resolve,
      publishVersionAdvisory: ({ checked, advisory }) =>
        Ref.update(providersRef, (current) =>
          current.map((p) =>
            p.instanceId === checked.instanceId ? { ...p, versionAdvisory: advisory } : p,
          ),
        ),
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          Layer.mock(ProviderInstanceRegistry)({
            getInstance: (id) => Effect.sync(() => owners.get(id)),
            policyDenial: (id) => Effect.sync(() => (denied.has(id) ? "blocked" : undefined)),
          }),
          mockSpawnerLayer((command) => {
            unexpected.push(command);
            return {};
          }),
        ),
      ),
    );
    return {
      owners,
      denied,
      providersRef,
      check: (id?: ProviderInstanceId) =>
        runner.checkForUpdates(id).pipe(
          Effect.tap(() =>
            Effect.gen(function* () {
              assert.deepEqual(unexpected, []);
              assert.deepEqual(yield* Ref.get(updateStatesRef), []);
            }),
          ),
          Effect.map((result) => result.providers),
        ),
    };
  });

  it.effect(
    "bypasses a warm cache for the selected account and clears an unverified release",
    () => {
      const requests: string[] = [];
      const responses = [
        Response.json({ version: "0.162.0" }),
        Response.json({ version: "0.163.0" }),
        new Response(null, { status: 503 }),
      ];
      return Effect.gen(function* () {
        assert.equal(yield* resolveLatestProviderVersion(owned), "0.162.0");
        const account = advised("0.162.0");
        const other = { ...account, instanceId: ProviderInstanceId.make("work") };
        const resolved: Array<[ProviderInstanceId, boolean | undefined]> = [];
        const { check } = yield* makeCheck([account, other], (id, _, options) => {
          resolved.push([id, options?.fresh]);
          return Effect.succeed(owned);
        });
        const [updated, untouched] = yield* check(CODEX_INSTANCE_ID);
        assert.strictEqual(untouched, other);
        assert.equal(updated?.versionAdvisory?.latestVersion, "0.163.0");
        assert.equal(updated?.versionAdvisory?.installationId, installationTargetKey(owned));
        assert.equal(updated?.versionAdvisory?.status, "behind_latest");
        assert.equal(updated?.checkedAt, account.checkedAt);
        assert.equal(yield* resolveLatestProviderVersion(owned), "0.163.0");
        const [miss] = yield* check(CODEX_INSTANCE_ID);
        assert.equal(miss?.versionAdvisory?.status, "unknown");
        assert.isNull(miss?.versionAdvisory?.latestVersion);
        assert.isTrue(resolved.every(([id, fresh]) => id === CODEX_INSTANCE_ID && fresh));
        assert.lengthOf(requests, 3);
        assert.isTrue(
          requests.every((url) => url === "https://registry.npmjs.org/%40openai%2Fcodex/latest"),
        );
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            settingsLayer({ enableProviderUpdateChecks: true }),
            Layer.succeed(
              HttpClient.HttpClient,
              HttpClient.make((request) =>
                Effect.sync(() => {
                  requests.push(request.url);
                  return HttpClientResponse.fromWeb(request, responses.shift()!);
                }),
              ),
            ),
          ),
        ),
      );
    },
  );

  it.effect(
    "skips disabled checks, unavailable accounts, active installers and policy denials",
    () =>
      Effect.gen(function* () {
        const settings = yield* ServerSettingsService;
        const allowed = advised("0.162.0");
        const id = ProviderInstanceId.make;
        const candidates: ServerProvider[] = [
          allowed,
          { ...allowed, instanceId: id("disabled"), enabled: false },
          { ...allowed, instanceId: id("missing"), installed: false },
          { ...allowed, instanceId: id("pending"), version: null },
          { ...allowed, instanceId: id("unavailable"), availability: "unavailable" },
          {
            ...allowed,
            instanceId: id("busy"),
            updateState: {
              status: "queued",
              startedAt: null,
              finishedAt: null,
              message: null,
              output: null,
            },
          },
          { ...allowed, instanceId: id("retired") },
          { ...allowed, instanceId: id("denied") },
          { ...baseOpenCodeProvider, version: "1.0.0" },
        ];
        const resolved: ProviderInstanceId[] = [];
        const { check, owners, denied } = yield* makeCheck(candidates, (instanceId) => {
          resolved.push(instanceId);
          return Effect.succeed({ ...owned, latestVersion: "0.161.0" });
        }).pipe(
          Effect.provideService(ManagedPolicy, {
            ...(yield* ManagedPolicy),
            summary: {
              organization: "Example",
              lockedSettings: [],
              limits: { providers: { allowedDrivers: [CODEX_DRIVER] } },
            },
          }),
        );
        owners.delete(id("retired"));
        denied.add(id("denied"));
        yield* check();
        assert.deepEqual(resolved, []);
        yield* settings.updateSettings({ enableProviderUpdateChecks: true });
        const [result] = yield* check();
        assert.deepEqual(resolved, [CODEX_INSTANCE_ID]);
        assert.equal(result?.versionAdvisory?.status, "current");
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            settingsLayer({ enableProviderUpdateChecks: false }),
            latestVersionHttpClient("0.163.0"),
          ),
        ),
      ),
  );

  it.effect(
    "discards release results if the owner, account revision, policy or update preference changes",
    () =>
      Effect.gen(function* () {
        const settings = yield* ServerSettingsService;
        for (const change of ["rebuild", "policy", "account", "busy", "disable"]) {
          const account = advised("0.162.0");
          let duringLookup: Effect.Effect<void> = Effect.void;
          const fresh: Array<boolean | undefined> = [];
          const { check, owners, denied, providersRef } = yield* makeCheck([account], () =>
            Effect.succeed({
              ...owned,
              lookupLatestVersion: (force) => {
                fresh.push(force);
                return duringLookup.pipe(Effect.as("0.163.0"));
              },
            }),
          );
          duringLookup =
            change === "rebuild"
              ? Effect.sync(() => {
                  owners.set(account.instanceId, { ...owners.get(account.instanceId)! });
                })
              : change === "policy"
                ? Effect.sync(() => {
                    denied.add(account.instanceId);
                  })
                : change === "account"
                  ? settings
                      .updateSettings({ providers: { codex: { binaryPath: "/changed/codex" } } })
                      .pipe(Effect.orDie, Effect.asVoid)
                  : change === "busy"
                    ? Ref.set(providersRef, [
                        {
                          ...account,
                          updateState: {
                            status: "running",
                            startedAt: null,
                            finishedAt: null,
                            message: null,
                            output: null,
                          },
                        },
                      ])
                    : settings
                        .updateSettings({ enableProviderUpdateChecks: false })
                        .pipe(Effect.orDie, Effect.asVoid);
          const [result] = yield* check();
          assert.deepEqual(fresh, [true], change);
          assert.strictEqual(result?.versionAdvisory, account.versionAdvisory, change);
        }
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            settingsLayer({ enableProviderUpdateChecks: true }),
            latestVersionHttpClient("0.163.0"),
          ),
        ),
      ),
  );

  it.effect("clears a timed-out offer without delaying publication for another account", () =>
    Effect.gen(function* () {
      const account = advised("0.162.0");
      const other = { ...account, instanceId: ProviderInstanceId.make("other") };
      const started = yield* Deferred.make<void>();
      const { check, providersRef } = yield* makeCheck([account, other], (id) =>
        Effect.succeed(
          id === account.instanceId
            ? {
                ...owned,
                lookupLatestVersion: () =>
                  Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never)),
              }
            : { ...owned, latestVersion: "0.163.0" },
        ),
      );
      const checking = yield* check().pipe(Effect.forkScoped);
      yield* Deferred.await(started);
      yield* TestClock.adjust("1 second");
      assert.equal((yield* Ref.get(providersRef))[1]?.versionAdvisory?.latestVersion, "0.163.0");
      yield* TestClock.adjust("24 seconds");
      const [result] = yield* Fiber.join(checking);
      assert.equal(result?.versionAdvisory?.status, "unknown");
      assert.isFalse(result?.versionAdvisory?.canUpdate);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          settingsLayer({ enableProviderUpdateChecks: true }),
          latestVersionHttpClient("0.163.0"),
        ),
      ),
    ),
  );

  it.effect("does not attach an offer to a replacement executable", () =>
    Effect.gen(function* () {
      let moved = false;
      const { check } = yield* makeCheck([advised("0.162.0")], () =>
        Effect.sync(() => ({
          ...owned,
          ...(moved ? { commandPath: "/new/codex" } : {}),
          lookupLatestVersion: () =>
            Effect.sync(() => {
              moved = true;
              return "0.163.0";
            }),
        })),
      );
      const [result] = yield* check();
      assert.isTrue(moved);
      assert.equal(result?.versionAdvisory?.status, "unknown");
      assert.isFalse(result?.versionAdvisory?.canUpdate);
      assert.isUndefined(result?.versionAdvisory?.installationId);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          settingsLayer({ enableProviderUpdateChecks: true }),
          latestVersionHttpClient("0.163.0"),
        ),
      ),
    ),
  );

  it.effect(
    "waits for one managed release check across accounts and recognizes the Antigravity prefix",
    () => {
      let checks = 0;
      return Effect.gen(function* () {
        const account = {
          ...baseProvider,
          driver: ProviderDriverKind.make("antigravity"),
          instanceId: ProviderInstanceId.make("antigravity"),
          version: "agy_acp_server_1.2.3",
        };
        const { check } = yield* makeCheck(
          [account, { ...account, instanceId: ProviderInstanceId.make("work") }],
          () =>
            Effect.sync(() => ({
              provider: account.driver,
              packageName: null,
              commandPath: "/managed",
              managedRuntime: true as const,
              latestVersion: checks ? "1.2.4" : "1.2.3",
              update: null,
              managedUpdate: {
                installedVersion: "1.2.3",
                lockKey: "managed",
                run: () => Effect.die("unexpected installer"),
              },
            })),
        );
        const result = yield* check();
        assert.equal(checks, 1);
        for (const p of result) {
          assert.equal(p.versionAdvisory?.currentVersion, "1.2.3");
          assert.equal(p.versionAdvisory?.latestVersion, "1.2.4");
          assert.isTrue(p.versionAdvisory?.canUpdate);
        }
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            settingsLayer({ enableProviderUpdateChecks: true }),
            latestVersionHttpClient("0.163.0"),
            Layer.mock(AntigravityInstallation)({
              managedDirectory: "/managed",
              checkForUpdate: Effect.sync(() => {
                checks++;
              }),
            }),
          ),
        ),
      );
    },
  );
});

it.effect(
  "waits a full day, pins one release for shared accounts and retries a failure just once",
  () => {
    const invoked: string[] = [];
    return Effect.gen(function* () {
      const account = advised("0.162.0");
      const other = { ...account, instanceId: ProviderInstanceId.make("work") };
      const { registry, providersRef } = yield* makeRegistry([account, other]);
      const configured = {
        ...registry,
        getProviderMaintenanceCapabilitiesForInstance: () => Effect.succeed(owned),
      };
      const runner = yield* makeTestRunner(configured);
      const seen: Auto.SeenReleases = new Map();
      let checks = 0;
      let busyAt = 0;
      const sweep = Auto.sweep(
        Effect.sync(() => ++checks < busyAt),
        seen,
      ).pipe(
        Effect.provideService(ProviderRegistry, configured),
        Effect.provideService(ProviderMaintenanceRunner.ProviderMaintenanceRunner, runner),
      );
      yield* sweep;
      assert.equal(seen.size, 0);
      busyAt = Infinity;
      yield* sweep;
      assert.equal(seen.size, 1);
      yield* TestClock.adjust("23 hours");
      yield* sweep;
      assert.deepEqual(invoked, []);
      yield* TestClock.adjust("1 hour");
      busyAt = checks + 5;
      yield* sweep;
      assert.deepEqual(invoked, []);
      assert.isUndefined((yield* registry.getProviders)[0]?.updateState);
      busyAt = Infinity;
      yield* sweep;
      yield* sweep;
      assert.deepEqual(invoked, ["@openai/codex@0.162.0"]);
      assert.deepEqual(
        (yield* registry.getProviders).map((p) => p.updateState?.status),
        ["failed", "failed"],
      );
      yield* TestClock.adjust("1 day");
      yield* sweep;
      yield* TestClock.adjust("1 day");
      yield* sweep;
      assert.lengthOf(invoked, 2);
      yield* Ref.set(providersRef, [advised("0.163.0")]);
      yield* sweep;
      yield* TestClock.adjust("1 day");
      yield* sweep;
      assert.lengthOf(invoked, 2, "the fresh release check still reports the previous version");
      yield* Ref.set(providersRef, [account]);
      yield* sweep;
      assert.lengthOf(invoked, 2);
      yield* TestClock.adjust("1 day");
      yield* sweep;
      assert.lengthOf(invoked, 3);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          latestVersionHttpClient("0.162.0"),
          mockSpawnerLayer((_command, args, env) => {
            assert.equal(env?.CODEX_HOME, "/sample");
            assert.equal(env?.PATH, "/sample/bin");
            assert.isUndefined(env?.OPENAI_API_KEY);
            assert.isUndefined(env?.APPIMAGE);
            assert.isUndefined(env?.NODE_OPTIONS);
            invoked.push(args.at(-1)!);
            return { code: 1 };
          }),
        ),
      ),
    );
  },
);

it.effect("restarts the automatic wait when a shared account cannot verify the release", () =>
  Effect.gen(function* () {
    const account = advised("0.162.0");
    const work = { ...account, instanceId: ProviderInstanceId.make("work") };
    const advisory = { ...work.versionAdvisory!, installationId: installationTargetKey(owned)! };
    const { registry, providersRef } = yield* makeRegistry([account, work]);
    let owner: ProviderMaintenanceCapabilities = owned;
    const seen: Auto.SeenReleases = new Map();
    const attempts: string[] = [];
    const sweep = Auto.sweep(Effect.succeed(true), seen).pipe(
      Effect.provideService(ProviderRegistry, {
        ...registry,
        getProviderMaintenanceCapabilitiesForInstance: (id) =>
          Effect.succeed(id === work.instanceId ? owner : owned),
      }),
      Effect.provideService(ProviderMaintenanceRunner.ProviderMaintenanceRunner, {
        checkForUpdates: () => Effect.die("unexpected check"),
        updateProvider: (target) => {
          attempts.push(typeof target === "string" ? target : target.instanceId!);
          return Effect.succeed({ providers: [] });
        },
        installProvider: () => Effect.die("unexpected install"),
      }),
    );
    for (const [reason, sibling, capabilities] of [
      ["missing version", { ...work, version: null }, owned],
      [
        "missing advisory",
        { ...baseProvider, instanceId: work.instanceId, version: work.version },
        owned,
      ],
      [
        "unverified release",
        {
          ...work,
          versionAdvisory: {
            ...advisory,
            status: "unknown",
            latestVersion: null,
            canUpdate: false,
          },
        },
        owned,
      ],
      ["disallowed update", { ...work, versionAdvisory: { ...advisory, canUpdate: false } }, owned],
      ["unknown installer", work, { ...owned, update: null }],
      ["different installer for the same executable", work, { ...owned, releaseChannel: "other" }],
      [
        "lost owner",
        { ...work, versionAdvisory: advisory },
        { provider: CODEX_DRIVER, packageName: null, update: null },
      ],
    ] as const) {
      owner = owned;
      yield* Ref.set(providersRef, [account, work]);
      yield* sweep;
      assert.equal(seen.size, 1);
      yield* TestClock.adjust("1 day");
      owner = capabilities;
      for (const accounts of [
        [account, sibling],
        [sibling, account],
      ]) {
        yield* Ref.set(providersRef, accounts);
        yield* sweep;
        assert.deepEqual(attempts, [], reason);
        assert.equal(seen.size, 0, reason);
      }
    }
    owner = owned;
    yield* Ref.set(providersRef, [account, work]);
    yield* sweep;
    yield* TestClock.adjust("23 hours");
    yield* sweep;
    assert.deepEqual(attempts, []);
    yield* TestClock.adjust("1 hour");
    yield* sweep;
    assert.lengthOf(attempts, 1);
  }),
);

it.effect("keeps automatic waits separate and skips inactive accounts and unrelated drivers", () =>
  Effect.gen(function* () {
    const account = advised("0.162.0");
    const other = { ...baseProvider, instanceId: ProviderInstanceId.make("other") };
    const { registry } = yield* makeRegistry([
      account,
      other,
      { ...other, instanceId: ProviderInstanceId.make("off"), enabled: false },
      { ...other, instanceId: ProviderInstanceId.make("missing"), installed: false },
      baseCursorProvider,
    ]);
    const seen: Auto.SeenReleases = new Map();
    const resolved: string[] = [];
    const sweep = Auto.sweep(Effect.succeed(true), seen).pipe(
      Effect.provideService(ProviderRegistry, {
        ...registry,
        getProviderMaintenanceCapabilitiesForInstance: (id) => {
          resolved.push(id);
          return Effect.succeed(
            id === other.instanceId ? { ...owned, commandPath: "/other/codex" } : owned,
          );
        },
      }),
      Effect.provideService(ProviderMaintenanceRunner.ProviderMaintenanceRunner, {
        checkForUpdates: () => Effect.die("unexpected check"),
        updateProvider: () => Effect.die("unexpected update"),
        installProvider: () => Effect.die("unexpected install"),
      }),
    );
    yield* sweep;
    assert.deepEqual(resolved, [account.instanceId, other.instanceId]);
    assert.deepEqual([...seen.keys()], [installationTargetKey(owned)]);
  }),
);

it.effect("does not carry a waiting period through a pulled or incompatible release", () =>
  Effect.gen(function* () {
    const { registry, providersRef } = yield* makeRegistry(advised("0.162.0"));
    let capabilities: ProviderMaintenanceCapabilities = owned;
    const configured = {
      ...registry,
      getProviderMaintenanceCapabilitiesForInstance: () => Effect.succeed(capabilities),
    };
    const seen: Auto.SeenReleases = new Map();
    const sweep = Auto.sweep(Effect.succeed(true), seen).pipe(
      Effect.provideService(ProviderRegistry, configured),
      Effect.provideService(ProviderMaintenanceRunner.ProviderMaintenanceRunner, {
        checkForUpdates: () => Effect.die("unexpected check"),
        updateProvider: () => Effect.die("unsafe update"),
        installProvider: () => Effect.die("unexpected install"),
      }),
    );
    yield* sweep;
    assert.equal(seen.size, 1);
    yield* TestClock.adjust("1 day");
    yield* Ref.set(providersRef, [
      advised("0.162.0"),
      {
        ...advised("0.162.0"),
        instanceId: ProviderInstanceId.make("work"),
        compatibilityAdvisory: {
          status: "supported",
          latestVersionStatus: "broken",
          recommendedVersion: null,
          recommendedRange: null,
          message: null,
        },
      },
    ]);
    yield* sweep;
    assert.equal(seen.size, 0);
    yield* Ref.set(providersRef, [advised("0.162.0")]);
    yield* sweep;
    assert.equal(seen.size, 1);
    yield* Ref.set(providersRef, []);
    yield* sweep;
    assert.equal(seen.size, 0);
    yield* Ref.set(providersRef, [advised("0.162.0")]);
    capabilities = lifecycleFor(CURSOR_DRIVER);
    yield* sweep;
    assert.equal(seen.size, 0);
  }),
);

it.effect("refuses a changed path, a newly broken release and a switched driver", () =>
  Effect.gen(function* () {
    const { registry } = yield* makeRegistry(advised("0.162.0"));
    const updater = yield* makeTestRunner({
      ...registry,
      getProviderMaintenanceCapabilitiesForInstance: (_id, _kind, opts) =>
        Effect.succeed(opts?.fresh ? { ...owned, commandPath: "/other/codex" } : owned),
    });
    const result = yield* updater.updateProvider(CODEX_DRIVER);
    assert.include(result.providers[0]?.updateState?.message ?? "", "changed");
    const stable = yield* makeTestRunner({
      ...registry,
      getProviderMaintenanceCapabilitiesForInstance: () => Effect.succeed(owned),
    });
    const rejected = yield* stable.updateProvider(CODEX_DRIVER);
    assert.include(rejected.providers[0]?.updateState?.message ?? "", "incompatible");
    yield* stable
      .updateProvider({ provider: OPENCODE_DRIVER, instanceId: CODEX_INSTANCE_ID })
      .pipe(Effect.flip);
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        latestVersionHttpClient("0.142.0"),
        mockSpawnerLayer(() => {
          throw Error("wrong target");
        }),
      ),
    ),
  ),
);

it.effect("a busy sibling blocks manual updates and quietly defers an automatic attempt", () =>
  Effect.gen(function* () {
    const { registry } = yield* makeRegistry([
      advised("0.162.0"),
      { ...advised("0.162.0"), instanceId: ProviderInstanceId.make("work") },
    ]);
    const runner = yield* makeTestRunner({
      ...registry,
      getProviderMaintenanceCapabilitiesForInstance: () => Effect.succeed(owned),
    }).pipe(
      Effect.provideService(Gate.ProviderInstallationGate, {
        ...Gate.make({ isInstalling: () => Effect.succeed(false), hold: () => Effect.void }),
        update: (ids, _run, _location, options) => {
          assert.deepEqual(ids, [CODEX_INSTANCE_ID, ProviderInstanceId.make("work")]);
          return options!.onTimeout;
        },
      }),
    );
    const manual = yield* runner.updateProvider(CODEX_DRIVER);
    assert.include(manual.providers[0]?.updateState?.message ?? "", "still in use");
    const auto = yield* runner.updateProvider({
      provider: CODEX_DRIVER,
      automatic: {
        canStart: Effect.succeed(true),
        installationId: installationTargetKey(owned)!,
        version: "0.162.0",
      },
    });
    assert.deepEqual(auto, manual);
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        latestVersionHttpClient("0.162.0"),
        mockSpawnerLayer(() => {
          throw Error("unexpected spawn");
        }),
      ),
    ),
  ),
);

it.effect(
  "does not substitute latest when a reviewed version is not an approved recommendation",
  () =>
    Effect.gen(function* () {
      const { registry } = yield* makeRegistry(advised("0.162.0"));
      const runner = yield* makeTestRunner({
        ...registry,
        getProviderMaintenanceCapabilitiesForInstance: () => Effect.succeed(owned),
      });
      const result = yield* runner.updateProvider({
        provider: CODEX_DRIVER,
        targetVersion: "0.160.0",
      });
      assert.include(result.providers[0]?.updateState?.message ?? "", "no longer recommended");
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          latestVersionHttpClient("0.162.0"),
          mockSpawnerLayer(() => {
            throw Error("unexpected spawn");
          }),
        ),
      ),
    ),
);

it.effect("lets a slow provider update retain its lock after the transport timeout", () => {
  const started = Deferred.makeUnsafe<void>();
  return Effect.gen(function* () {
    const { registry } = yield* makeRegistry(baseCursorProvider);
    const runner = yield* makeTestRunner(registry);
    const first = yield* runner.updateProvider(CURSOR_DRIVER).pipe(Effect.forkScoped);
    yield* Deferred.await(started);
    yield* TestClock.adjust("6 minutes");
    const duplicate = yield* runner.updateProvider(CURSOR_DRIVER).pipe(Effect.flip);
    assert.include(duplicate.reason, "already running");
    yield* TestClock.adjust("2 minutes");
    const final = yield* Fiber.join(first);
    assert.equal(final.providers[0]?.updateState?.status, "succeeded");
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        latestVersionHttpClient("1.0.0"),
        mockSpawnerLayer(() => ({
          exitCode: Deferred.succeed(started, undefined).pipe(
            Effect.andThen(Effect.sleep("7 minutes")),
            Effect.as(ChildProcessSpawner.ExitCode(0)),
          ),
        })),
      ),
    ),
  );
});

describe("reviewed provider updates", () => {
  const latest = "0.162.0";
  const review = Effect.gen(function* () {
    const settings = yield* ServerSettingsService;
    const accountVersion = providerAccountVersions(yield* settings.getSettings)[CODEX_INSTANCE_ID]!;
    return {
      provider: CODEX_DRIVER,
      instanceId: CODEX_INSTANCE_ID,
      expected: {
        installationId: installationTargetKey(owned)!,
        accountVersion,
        latestVersion: latest,
      },
    };
  });
  const account: ServerProvider = {
    ...advised(latest),
    versionAdvisory: {
      ...advised(latest).versionAdvisory!,
      installationId: installationTargetKey(owned)!,
    },
  };

  it.effect("rejects a missing or stale account, installation or release before scheduling", () =>
    Effect.gen(function* () {
      const { registry, updateStatesRef } = yield* makeRegistry(account);
      const runner = yield* makeTestRunner({
        ...registry,
        getProviderMaintenanceCapabilitiesForInstance: () => Effect.succeed(owned),
      });
      const target = yield* review;
      for (const patch of [
        { accountVersion: "stale" },
        { installationId: "another" },
        { latestVersion: "0.170.0" },
      ]) {
        const error = yield* runner
          .updateProvider({ ...target, expected: { ...target.expected, ...patch } })
          .pipe(Effect.flip);
        assert.include(error.reason, "Review updates again");
      }
      yield* runner.updateProvider({ ...target, instanceId: undefined }).pipe(Effect.flip);
      yield* runner.updateProvider({ ...target, targetVersion: latest }).pipe(Effect.flip);
      yield* (yield* ServerSettingsService).updateSettings({ enableProviderUpdateChecks: false });
      yield* runner.updateProvider(target).pipe(Effect.flip);
      assert.deepEqual(yield* Ref.get(updateStatesRef), []);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          settingsLayer({ enableProviderUpdateChecks: true }),
          latestVersionHttpClient(latest),
          mockSpawnerLayer(() => ({ code: 1 })),
        ),
      ),
    ),
  );

  for (const scenario of ["changed account", "changed release", "same release"] as const) {
    it.effect(`checks the review after waiting for the installation with a ${scenario}`, () => {
      const invoked: string[] = [];
      return Effect.gen(function* () {
        const settings = yield* ServerSettingsService;
        const { registry } = yield* makeRegistry(account);
        const runner = yield* makeTestRunner({
          ...registry,
          getProviderMaintenanceCapabilitiesForInstance: () => Effect.succeed(owned),
          refreshInstance: (id) =>
            scenario === "changed account"
              ? settings
                  .updateSettings({ providers: { codex: { binaryPath: "/changed" } } })
                  .pipe(Effect.orDie, Effect.andThen(registry.refreshInstance(id)))
              : registry.refreshInstance(id),
        });
        const result = yield* runner.updateProvider(yield* review);
        const state = result.providers[0]!.updateState!;
        if (scenario === "same release") {
          assert.deepEqual(invoked, ["@openai/codex@0.162.0"]);
          assert.equal(
            state.status,
            "unchanged",
            "a zero exit code alone does not prove activation",
          );
        } else {
          assert.deepEqual(invoked, []);
          assert.equal(state.status, "failed");
        }
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            settingsLayer({ enableProviderUpdateChecks: true }),
            latestVersionHttpClient(scenario === "changed release" ? "0.163.0" : latest),
            mockSpawnerLayer((_command, args) => {
              invoked.push(args.at(-1)!);
              return {};
            }),
          ),
        ),
      );
    });
  }

  const work = ProviderInstanceId.make("work");
  const sharedSettings = () =>
    settingsLayer({
      enableProviderUpdateChecks: true,
      providerInstances: { [work]: { driver: CODEX_DRIVER, displayName: "Work" } },
    });
  const sharedReview = Effect.gen(function* () {
    const target = yield* review;
    const settings = yield* ServerSettingsService;
    const versions = providerAccountVersions(yield* settings.getSettings);
    const accountVersions = {
      [CODEX_INSTANCE_ID]: target.expected.accountVersion,
      [work]: versions[work]!,
    };
    return { ...target, expected: { ...target.expected, accountVersions } };
  });

  it.effect("requires the exact set of reviewed revisions for a shared installation", () =>
    Effect.gen(function* () {
      const { registry, updateStatesRef } = yield* makeRegistry([
        account,
        { ...account, instanceId: work },
      ]);
      const runner = yield* makeTestRunner({
        ...registry,
        getProviderMaintenanceCapabilitiesForInstance: () => Effect.succeed(owned),
      });
      const target = yield* sharedReview;
      const { accountVersions, ...expected } = target.expected;
      for (const offer of [
        expected,
        { ...expected, accountVersions: { ...accountVersions, [work]: "replaced" } },
        { ...expected, accountVersions: { ...accountVersions, [CODEX_INSTANCE_ID]: "stale" } },
        { ...expected, accountVersions: { ...accountVersions, extra: "unexpected" } },
      ]) {
        const error = yield* runner
          .updateProvider({ ...target, expected: offer })
          .pipe(Effect.flip);
        assert.include(error.reason, "Review updates again");
      }
      assert.deepEqual(yield* Ref.get(updateStatesRef), []);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          sharedSettings(),
          latestVersionHttpClient(latest),
          mockSpawnerLayer(() => ({})),
        ),
      ),
    ),
  );

  for (const change of ["replaced", "added", "moved", "changed installer", "unrelated"] as const) {
    it.effect(`rechecks shared accounts before launching when one is ${change}`, () => {
      let spawned = false;
      return Effect.gen(function* () {
        const settings = yield* ServerSettingsService;
        const target = yield* sharedReview;
        const { registry, providersRef } = yield* makeRegistry([
          account,
          { ...account, instanceId: work },
        ]);
        let changed = false;
        const runner = yield* makeTestRunner({
          ...registry,
          getProviderMaintenanceCapabilitiesForInstance: (id) => {
            if (changed && id === work) {
              if (change === "moved")
                return Effect.succeed({ ...owned, commandPath: "/another/codex" });
              if (change === "changed installer")
                return Effect.succeed({ ...owned, update: { ...owned.update!, lockKey: "other" } });
            }
            return Effect.succeed(owned);
          },
          refreshInstance: (id) =>
            Effect.gen(function* () {
              if (!changed) {
                changed = true;
                if (change === "replaced") {
                  yield* settings
                    .updateProviderInstance({
                      operation: "edit",
                      instanceId: work,
                      driver: CODEX_DRIVER,
                      target: "instance",
                      version: target.expected.accountVersions[work]!,
                      changes: { displayName: "Replacement" },
                    })
                    .pipe(Effect.orDie);
                } else if (change === "added") {
                  yield* Ref.update(providersRef, (rows) => [
                    ...rows,
                    { ...account, instanceId: ProviderInstanceId.make("new") },
                  ]);
                } else if (change === "unrelated") {
                  yield* settings
                    .updateSettings({ providers: { claudeAgent: { binaryPath: "/other" } } })
                    .pipe(Effect.orDie);
                }
              }
              return yield* registry.refreshInstance(id);
            }),
        });
        const result = yield* runner.updateProvider(target);
        assert.equal(spawned, change === "unrelated");
        assert.equal(
          result.providers[0]?.updateState?.status,
          change === "unrelated" ? "unchanged" : "failed",
        );
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            sharedSettings(),
            latestVersionHttpClient(latest),
            mockSpawnerLayer(() => {
              spawned = true;
              return {};
            }),
          ),
        ),
      );
    });
  }

  for (const scenario of [
    "manual",
    "automatic",
    "new offer",
    "new root",
    "failure",
    "different activation",
    "stale sibling",
    "broken sibling",
  ] as const) {
    it.effect(
      `routes a managed update to the right installation without a shell (${scenario})`,
      () => {
        let spawned = false;
        return Effect.gen(function* () {
          const invoked: string[] = [];
          let active = false;
          const capabilities: ProviderMaintenanceCapabilities = {
            managedRuntime: true,
            provider: CODEX_DRIVER,
            commandPath: "/managed/codex",
            packageName: null,
            update: null,
            latestVersion: latest,
            managedUpdate: {
              installedVersion: "0.161.0",
              lockKey: "codex-managed",
              run: (pin, progress) =>
                Effect.gen(function* () {
                  invoked.push(pin);
                  yield* progress("Verifying the download.");
                  if (scenario === "failure")
                    return yield* Effect.fail(new Error("private file /home/test/credential"));
                  active = true;
                }),
            },
          };
          const installationId = installationTargetKey(capabilities)!;
          const first = {
            ...account,
            versionAdvisory: { ...account.versionAdvisory!, installationId, updateCommand: null },
          };
          const second = { ...first, instanceId: ProviderInstanceId.make("work") };
          const { registry, providersRef, updateStatesRef } = yield* makeRegistry([first, second]);
          const configured: ProviderRegistryShape = {
            ...registry,
            getProviderMaintenanceCapabilitiesForInstance: (_id, _provider, opts) => {
              if (active) {
                const { managedUpdate: _update, ...current } = capabilities;
                return Effect.succeed(
                  scenario === "new root" ? { ...current, commandPath: "/different" } : current,
                );
              }
              return Effect.succeed(
                opts?.fresh && scenario === "new offer"
                  ? { ...capabilities, latestVersion: "0.163.0" }
                  : capabilities,
              );
            },
            refreshInstance: (id) =>
              Ref.updateAndGet(providersRef, (all) =>
                all.map((p) =>
                  active && p.instanceId === id && !(scenario === "stale sibling" && id === work)
                    ? {
                        ...p,
                        version: scenario === "different activation" ? "0.163.0" : latest,
                        status: scenario === "broken sibling" && id === work ? "error" : p.status,
                      }
                    : p,
                ),
              ),
          };
          const runner = yield* makeTestRunner(configured);
          if (scenario === "automatic") {
            const seen: Auto.SeenReleases = new Map();
            const sweep = Auto.sweep(Effect.succeed(true), seen).pipe(
              Effect.provideService(ProviderRegistry, configured),
              Effect.provideService(ProviderMaintenanceRunner.ProviderMaintenanceRunner, runner),
            );
            yield* sweep;
            assert.equal(seen.size, 1);
            assert.deepEqual(invoked, []);
            yield* TestClock.adjust("24 hours");
            yield* sweep;
          } else {
            const target = yield* sharedReview;
            yield* runner.updateProvider({
              ...target,
              expected: { ...target.expected, installationId },
            });
          }
          const states = yield* Ref.get(updateStatesRef);
          assert.isFalse(spawned);
          assert.deepEqual(invoked, scenario === "new offer" ? [] : [latest]);
          assert.notInclude(JSON.stringify(states), "credential");
          if (invoked.length)
            assert.isTrue(states.some((s) => s.message === "Verifying the download."));
          const result = yield* registry.getProviders;
          const status =
            scenario === "new offer" || scenario === "failure"
              ? "failed"
              : scenario === "new root" ||
                  scenario === "different activation" ||
                  scenario === "stale sibling" ||
                  scenario === "broken sibling"
                ? "unchanged"
                : "succeeded";
          assert.deepEqual(
            result.map((p) => p.updateState?.status),
            [status, status],
          );
          if (status === "succeeded")
            assert.deepEqual(
              result.map((p) => p.version),
              [latest, latest],
            );
        }).pipe(
          Effect.provide(
            Layer.mergeAll(
              sharedSettings(),
              latestVersionHttpClient(latest),
              mockSpawnerLayer(() => {
                spawned = true;
                return { code: 1 };
              }),
            ),
          ),
        );
      },
    );
  }
});

it.effect.each([
  ["EACCES", "permission"],
  ["ECONNREFUSED", "reach the package registry"],
  ["E404", "find the requested release"],
] as const)("reports npm %s ahead of its hints and masks private details", ([code, reason]) =>
  Effect.gen(function* () {
    const { registry } = yield* makeRegistry();
    const runner = yield* makeTestRunner(registry);
    const result = yield* runner.updateProvider(CODEX_DRIVER);
    const state = result.providers[0]?.updateState;
    assert.equal(state?.status, "failed");
    assert.include(state?.message ?? "", code);
    assert.include(state?.message ?? "", reason);
    assert.notInclude(state?.message ?? "", "proxy");
    assert.notInclude(JSON.stringify(state), "private-value");
    assert.notInclude(JSON.stringify(state), "private-user");
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        latestVersionHttpClient("0.162.0"),
        mockSpawnerLayer(() => ({
          code: 1,
          stderr: [
            `npm error code ${code}`,
            "npm error syscall connect",
            "npm error FetchError: request to https://proxy:private-value@local/failed",
            "npm error If you are behind a proxy, check your config.",
            "npm error A complete log of this run can be found in: /Users/private-user/log",
          ].join("\n"),
          stdout: "_authToken=private-value",
        })),
      ),
    ),
  ),
);

describe("native provider updates", () => {
  for (const scenario of [
    "missing release",
    "changed channel",
    "new release after refresh",
    "deferred release changed after refresh",
    "already active",
    "automatic",
    "other revision",
    "verified",
  ] as const) {
    it.effect(
      `only runs and reports success for the selected launcher and revision (${scenario})`,
      () => {
        const driver = ProviderDriverKind.make("muse");
        const instanceId = ProviderInstanceId.make("muse");
        const latestVersion = "1.0.0-R10.2";
        const initial: ProviderMaintenanceCapabilities = {
          ...makeProviderMaintenanceCapabilities({
            provider: driver,
            packageName: "must-not-fall-back",
            updateExecutable: "/test/muse",
            updateArgs: ["--version"],
            updateLockKey: "muse:/test/muse",
            updateEnv: {
              MUSE_CHANNEL: "muse-stable",
              MUSE_SYNC_UPDATE: "1",
              MUSE_NO_AUTO_UPDATE: "0",
              MUSE_UPDATE_INTERVAL_SECONDS: "0",
              PATH: "/test/bin",
              META_API_KEY: "private",
              CLAUDE_CONFIG_DIR: "/private",
            },
          }),
          commandPath: "/test/muse",
          compareVersions: compareMuseVersions,
          releaseChannel: "muse-stable",
          requireVerifiedLatestVersion: true,
        };
        let refreshed = false;
        let spawned = false;
        let registryCalls = 0;
        return Effect.gen(function* () {
          const { registry, providersRef } = yield* makeRegistry({
            ...baseProvider,
            driver,
            instanceId,
            version: scenario === "already active" ? latestVersion : "1.0.0-R9",
          });
          const runner = yield* makeTestRunner({
            ...registry,
            getProviderMaintenanceCapabilitiesForInstance: (_id, _driver, options) => {
              if (!options?.fresh || scenario === "missing release") return Effect.succeed(initial);
              return Effect.succeed({
                ...initial,
                releaseChannel:
                  scenario === "changed channel" ? "muse-canary" : initial.releaseChannel!,
                ...(scenario === "deferred release changed after refresh"
                  ? {
                      lookupLatestVersion: (fresh?: boolean) =>
                        Effect.succeed(fresh && refreshed ? "1.0.0-R11" : latestVersion),
                    }
                  : {}),
                latestVersion:
                  scenario === "new release after refresh" && refreshed
                    ? "1.0.0-R11"
                    : latestVersion,
              });
            },
            refreshInstance: () =>
              Ref.updateAndGet(providersRef, (all) => {
                refreshed = true;
                return spawned
                  ? all.map((p) => ({
                      ...p,
                      version: scenario === "other revision" ? "1.0.0-R10.1" : latestVersion,
                    }))
                  : all;
              }),
          });
          const result = yield* runner.updateProvider({
            provider: driver,
            instanceId,
            ...(scenario === "automatic"
              ? {
                  automatic: {
                    installationId: installationTargetKey(initial)!,
                    version: latestVersion,
                    canStart: Effect.succeed(true),
                  },
                }
              : {}),
          });
          const state = result.providers[0]!.updateState;
          assert.equal(registryCalls, 0, "must not ask the package registry for native releases");
          assert.equal(spawned, scenario === "other revision" || scenario === "verified");
          assert.equal(
            state?.status,
            scenario === "automatic"
              ? undefined
              : scenario === "verified"
                ? "succeeded"
                : scenario === "other revision"
                  ? "unchanged"
                  : "failed",
          );
          if (scenario === "missing release")
            assert.include(state?.message ?? "", "release channel");
        }).pipe(
          Effect.provide(
            Layer.mergeAll(
              Layer.succeed(
                HttpClient.HttpClient,
                HttpClient.make(() => {
                  registryCalls += 1;
                  return Effect.die("unexpected fallback");
                }),
              ),
              mockSpawnerLayer((executable, args, env) => {
                assert.equal(executable, "/test/muse");
                assert.deepEqual(args, ["--version"]);
                assert.equal(env?.MUSE_CHANNEL, "muse-stable");
                assert.equal(env?.MUSE_SYNC_UPDATE, "1");
                assert.equal(env?.MUSE_NO_AUTO_UPDATE, "0");
                assert.equal(env?.MUSE_UPDATE_INTERVAL_SECONDS, "0");
                assert.equal(env?.PATH, "/test/bin");
                assert.isUndefined(env?.CLAUDE_CONFIG_DIR);
                assert.isUndefined(env?.META_API_KEY);
                spawned = true;
                return {};
              }),
            ),
          ),
        );
      },
    );
  }
});

for (const custom of [false, true]) {
  it.effect(
    "scopes stalled download limits to each Homebrew command and preserves a host override (" +
      custom +
      ")",
    () => {
      const configs: string[] = [];
      const files: string[] = [];
      const command = makeProviderMaintenanceCapabilities({
        provider: CODEX_DRIVER,
        packageName: null,
        updateExecutable: "/test/brew",
        updateArgs: ["upgrade", "codex"],
        updateLockKey: "homebrew",
      });
      return Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const { registry } = yield* makeRegistry({ ...baseProvider, version: "0.155.0" });
        let attempts = 0;
        const runner = yield* makeTestRunner({
          ...registry,
          getProviderMaintenanceCapabilitiesForInstance: () =>
            Effect.succeed({ ...command, latestVersion: "0.156.0", commandPath: "/test/codex" }),
        }).pipe(
          Effect.provide(
            mockSpawnerLayer((executable, _, env) => {
              assert.equal(executable, "/test/brew");
              const file = env?.HOMEBREW_CURLRC;
              assert.isString(file);
              files.push(file!);
              attempts++;
              return {
                exitCode: (custom
                  ? Effect.succeed("custom")
                  : fs.readFileString(file!).pipe(Effect.orDie)
                ).pipe(
                  Effect.map((body) => {
                    configs.push(body);
                    return ChildProcessSpawner.ExitCode(28);
                  }),
                ),
              };
            }),
          ),
        );
        for (let n = 0; n < 2; n++) {
          const result = yield* runner.updateProvider(CODEX_DRIVER);
          assert.equal(result.providers[0]?.updateState?.status, "failed");
          if (!custom) assert.isFalse(yield* fs.exists(files[n]!));
        }
        assert.equal(attempts, 2);
        if (custom) assert.deepStrictEqual(files, ["/custom/curlrc", "/custom/curlrc"]);
        else {
          assert.notEqual(files[0], files[1]);
          assert.isTrue(
            configs.every(
              (value) => value === "connect-timeout = 30\nspeed-limit = 1\nspeed-time = 120\n",
            ),
          );
        }
      }).pipe(
        Effect.provide(NodeFileSystem.layer),
        Effect.provide(latestVersionHttpClient("0.156.0")),
        Effect.provideService(
          HostProcessEnvironment,
          custom ? { HOMEBREW_CURLRC: "/custom/curlrc" } : {},
        ),
      );
    },
  );
}

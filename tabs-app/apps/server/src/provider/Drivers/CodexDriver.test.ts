import { codexAppServerArgs } from "../codexLaunchArgs.ts";
import * as CodexInstallation from "../CodexInstallation.ts";
import * as CodexManagedTokenBroker from "../CodexManagedTokenBroker.ts";
import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
// @effect-diagnostics nodeBuiltinImport:off
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  ProviderInstanceId,
  ProviderSessionId,
  ServerSettingsError,
  ThreadId,
  type ProviderInstallState,
  type ServerProvider,
} from "@tabs/contracts";
import { HostProcessPlatform } from "@tabs/shared/hostProcess";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { HttpClient, HttpClientResponse } from "effect/unstable/http";
import * as ChildProcess from "effect/unstable/process/ChildProcess";
import * as ChildProcessSpawner from "effect/unstable/process/ChildProcessSpawner";

import * as BackgroundPolicy from "../../background/BackgroundPolicy.ts";
import * as ServerConfig from "../../config.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as CodexResetCreditCoordinator from "../Layers/codexResetCredit.ts";
import * as ResetCreditCoordinator from "../resetCreditCoordinator.ts";
import * as ProviderEventLoggers from "../ProviderEventLoggers.ts";
import * as ModelManifest from "../ModelManifest.ts";
import {
  createProviderVersionAdvisory,
  ProviderVersionCache,
  resolveLatestProviderVersion,
} from "../providerMaintenance.ts";
import { CodexDriver } from "./CodexDriver.ts";
import { ProviderRuntimeGeneration } from "../ProviderRuntimeGeneration.ts";
import * as CodexAdapterV2 from "../../orchestration-v2/Adapters/CodexAdapterV2.ts";
import * as IdAllocator from "../../orchestration-v2/IdAllocator.ts";
import { ProviderAdapterV2RuntimePolicy } from "../../orchestration-v2/ProviderAdapter.ts";
import * as ProviderCredentialStore from "../ProviderCredentialStore.ts";

const layerTest = ServerConfig.layerTest(process.cwd(), {
  prefix: "t3-codex-driver-maintenance-",
}).pipe(
  Layer.provideMerge(NodeServices.layer),
  Layer.provideMerge(IdAllocator.layer),
  Layer.provideMerge(
    Layer.mock(CodexAdapterV2.CodexAppServerClientFactory)({
      open: () => Effect.die("Maintenance resolution must not open a Codex session"),
    }),
  ),
  Layer.provideMerge(
    Layer.mock(CodexInstallation.CodexInstallation)({
      managedDirectory: "unused-managed-installation",
    }),
  ),
  Layer.provideMerge(Layer.mock(ServerSecretStore.ServerSecretStore)({})),
  Layer.provideMerge(
    Layer.mock(CodexManagedTokenBroker.CodexManagedTokenBroker)({
      endpoint: Effect.succeed("unused-managed-token-endpoint"),
    }),
  ),
  Layer.provideMerge(
    Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
      getEnvironmentId: Effect.succeed(EnvironmentId.make("00000000-0000-4000-8000-000000000001")),
    }),
  ),
  Layer.provideMerge(ServerSettings.layerTest()),
  Layer.provideMerge(ModelManifest.layerTest),
  Layer.provideMerge(ResetCreditCoordinator.layerTest),
  Layer.provideMerge(CodexResetCreditCoordinator.layerTest),
  Layer.provideMerge(
    Layer.mock(BackgroundPolicy.BackgroundPolicy)({
      shouldRunScopeWork: () => Effect.succeed(false),
    }),
  ),
  Layer.provideMerge(
    Layer.succeed(
      ProviderEventLoggers.ProviderEventLoggers,
      ProviderEventLoggers.NoOpProviderEventLoggers,
    ),
  ),
  Layer.provideMerge(
    Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make(() => Effect.die("Disabled Codex must not make an HTTP request")),
    ),
  ),
);

// The `#!/bin/sh` stub below cannot be resolved as an executable on Windows.
const windowsHost = HostProcessPlatform.defaultValue() === "win32";

const noSpawn = ChildProcessSpawner.make(() =>
  Effect.die("Disabled Codex must not spawn a process"),
);
const encodeCredentials = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

// Managed update regression adapted from T3 Code, Copyright (c) 2026 T3 Tools Inc. (MIT).
const managedFixture = Effect.fn("managedFixture")(function* (
  options: {
    readonly enabled?: boolean;
    readonly checks?: boolean;
    readonly checkForUpdate?: Effect.Effect<void>;
    readonly settingsError?: boolean;
    readonly binaryPath?: string;
    readonly legacy?: boolean;
    readonly source?: "managed" | "local";
    readonly missing?: boolean;
    readonly stalePath?: boolean;
  } = {},
) {
  const installation = yield* CodexInstallation.CodexInstallation;
  const settings = yield* ServerSettings.ServerSettingsService;
  const config = yield* ServerConfig.ServerConfig;
  const managedDirectory = "/managed/tools/codex";
  const executablePath = (version: string) => `${managedDirectory}/${version}/bin/codex`;
  const state = yield* SubscriptionRef.make<ProviderInstallState>({
    driver: CodexDriver.driverKind,
    operationId: null,
    phase: "succeeded",
    downloadedBytes: 0,
    totalBytes: null,
    version: "0.177.3",
    installedVersion: "0.166.0",
    executablePath: options.stalePath ? "/other/bin/codex" : executablePath("0.166.0"),
    source: "managed",
    canRemove: true,
    message: null,
  });
  const preferences = yield* SubscriptionRef.make({
    ...(yield* settings.getSettings),
    enableProviderUpdateChecks: options.checks ?? true,
  });
  const enabled = options.enabled ?? true;
  let checks = 0;
  const checked = yield* Deferred.make<void>();
  const instance = yield* CodexDriver.create({
    instanceId: ProviderInstanceId.make("outdated-managed"),
    displayName: "Codex (managed)",
    enabled,
    environment: [],
    config: {
      ...CodexDriver.defaultConfig(),
      setupMode: "managed",
      binaryPath: options.binaryPath ?? "codex",
      homePath: NodePath.join(config.stateDir, "outdated-managed-home"),
    },
  }).pipe(
    Effect.provideService(ProviderRuntimeGeneration, options.legacy ? "legacy" : "v2"),
    Effect.provideService(ServerSettings.ServerSettingsService, {
      ...settings,
      getSettings: options.settingsError
        ? Effect.fail(new ServerSettingsError({ operation: "read-file", settingsPath: "test" }))
        : SubscriptionRef.get(preferences),
      streamChanges: SubscriptionRef.changes(preferences),
      subscribeChanges: Effect.succeed(SubscriptionRef.changes(preferences)),
    }),
    Effect.provideService(CodexInstallation.CodexInstallation, {
      ...installation,
      managedDirectory,
      resolve: () =>
        options.missing
          ? Effect.fail(
              new CodexInstallation.CodexInstallationError({
                operation: "resolve",
                detail: "No installation",
              }),
            )
          : SubscriptionRef.get(state).pipe(
              Effect.map(({ installedVersion }) => ({
                source: options.source ?? "managed",
                version: installedVersion!,
                executablePath: executablePath(installedVersion!),
                managedVersionDirectory: `${managedDirectory}/${installedVersion}`,
              })),
            ),
      state: SubscriptionRef.get(state),
      changes: SubscriptionRef.changes(state),
      checkForUpdate:
        options.checkForUpdate ??
        Effect.gen(function* () {
          checks++;
          yield* Deferred.succeed(checked, undefined);
          // A cached lookup can emit the same release without needing another probe.
          yield* SubscriptionRef.update(state, (current) => ({ ...current }));
        }),
      startUpdate: (version) =>
        SubscriptionRef.updateAndGet(state, (current) => ({
          ...current,
          phase: "succeeded" as const,
          operationId: "fixture-update",
          installedVersion: version,
          executablePath: executablePath(version),
        })),
    }),
    Effect.provide(
      Layer.mock(ServerSecretStore.ServerSecretStore)({
        get: () => Effect.succeed(Option.none()),
      }),
    ),
    Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, noSpawn),
  );
  const nextSnapshot = (matches: (snapshot: ServerProvider) => boolean) =>
    instance.snapshot.streamChanges.pipe(
      Stream.filter(matches),
      Stream.runHead,
      Effect.map(Option.getOrThrow),
      Effect.forkScoped({ startImmediately: true }),
    );
  return {
    snapshot: instance.snapshot,
    state,
    nextSnapshot,
    checked: Deferred.await(checked),
    checks: () => checks,
    setChecks: (value: boolean) =>
      SubscriptionRef.update(preferences, (current) => ({
        ...current,
        enableProviderUpdateChecks: value,
      })),
  };
});

it.layer(layerTest)("CodexDriver", (it) => {
  it.effect("publishes a managed offer and the activated release while signed out", () =>
    Effect.gen(function* () {
      const fixture = yield* managedFixture();
      yield* fixture.checked;
      const snapshot = yield* fixture.snapshot.refresh;
      expect(snapshot.auth.status).toBe("unauthenticated");
      expect(snapshot.version).toBe("0.166.0");
      expect(snapshot.versionAdvisory).toMatchObject({
        status: "behind_latest",
        currentVersion: "0.166.0",
        latestVersion: "0.177.3",
        canUpdate: true,
        updateCommand: null,
        installationId: expect.any(String),
      });
      expect(JSON.stringify(snapshot)).not.toContain("/managed/tools/codex");
      const capabilities = yield* fixture.snapshot.resolveMaintenance({ fresh: true });
      expect(capabilities.managedUpdate).toMatchObject({ installedVersion: "0.166.0" });
      const activated = yield* fixture.nextSnapshot((next) => next.version === "0.177.3");
      yield* capabilities.managedUpdate!.run("0.177.3", () => Effect.void);
      const updated = yield* Fiber.join(activated);
      expect(updated.auth.status).toBe("unauthenticated");
      expect(updated.versionAdvisory).toMatchObject({
        status: "current",
        currentVersion: "0.177.3",
        canUpdate: false,
        installationId: snapshot.versionAdvisory?.installationId,
      });
      expect((yield* fixture.snapshot.resolveMaintenance()).managedUpdate).toBeUndefined();
    }).pipe(Effect.scoped),
  );

  it.effect("reacts to managed offers and check preferences without a refresh loop", () =>
    Effect.gen(function* () {
      const fixture = yield* managedFixture({ checks: false });
      expect((yield* fixture.snapshot.refresh).versionAdvisory).toBeUndefined();
      expect(fixture.checks()).toBe(0);
      const enabled = yield* fixture.nextSnapshot((next) => !!next.versionAdvisory);
      yield* fixture.setChecks(true);
      yield* fixture.checked;
      expect((yield* Fiber.join(enabled)).versionAdvisory?.latestVersion).toBe("0.177.3");
      const offered = yield* fixture.nextSnapshot(
        (next) => next.versionAdvisory?.latestVersion === "0.178.0",
      );
      yield* SubscriptionRef.update(fixture.state, (state) => ({ ...state, version: "0.178.0" }));
      expect((yield* Fiber.join(offered)).versionAdvisory?.canUpdate).toBe(true);
      const disabled = yield* fixture.nextSnapshot((next) => !next.versionAdvisory);
      yield* fixture.setChecks(false);
      yield* Fiber.join(disabled);
      expect(
        (yield* fixture.snapshot.resolveMaintenance({ fresh: true })).managedUpdate,
      ).toBeUndefined();
      expect(fixture.checks()).toBeLessThanOrEqual(4);
    }).pipe(Effect.scoped),
  );

  it.effect("restores the same managed offer after cancellation", () =>
    Effect.gen(function* () {
      const fixture = yield* managedFixture();
      expect((yield* fixture.snapshot.refresh).versionAdvisory?.canUpdate).toBe(true);
      const busy = yield* fixture.nextSnapshot((next) => next.versionAdvisory?.canUpdate === false);
      yield* SubscriptionRef.update(fixture.state, (state) => ({
        ...state,
        phase: "downloading" as const,
        operationId: "cancelled-update",
      }));
      yield* Fiber.join(busy);
      expect((yield* fixture.snapshot.resolveMaintenance()).managedUpdate).toBeUndefined();
      const retry = yield* fixture.nextSnapshot((next) => next.versionAdvisory?.canUpdate === true);
      yield* SubscriptionRef.update(fixture.state, (state) => ({
        ...state,
        phase: "cancelled" as const,
      }));
      expect((yield* Fiber.join(retry)).versionAdvisory?.latestVersion).toBe("0.177.3");
    }).pipe(Effect.scoped),
  );

  it.effect("interrupts background managed lookups when the provider is released", () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const stopped = yield* Deferred.make<void>();
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* managedFixture({
            checkForUpdate: Deferred.succeed(started, undefined).pipe(
              Effect.andThen(Effect.never),
              Effect.ensuring(Deferred.succeed(stopped, undefined)),
            ),
          });
          yield* Deferred.await(started);
          expect(yield* Deferred.isDone(stopped)).toBe(false);
        }),
      );
      expect(yield* Deferred.isDone(stopped)).toBe(true);
    }),
  );

  it.effect.each([
    { name: "legacy", legacy: true },
    { name: "disabled", enabled: false },
    { name: "checks disabled", checks: false },
    { name: "unreadable settings", settingsError: true },
    { name: "custom binary", binaryPath: "/custom/bin/codex" },
    { name: "active local binary", source: "local" as const },
    { name: "missing executable", missing: true },
    { name: "stale installation path", stalePath: true },
  ])("keeps managed Codex manual for $name", (options) =>
    Effect.gen(function* () {
      const fixture = yield* managedFixture(options);
      const snapshot = yield* fixture.snapshot.refresh;
      expect(snapshot.enabled).toBe(options.enabled ?? true);
      expect(snapshot.versionAdvisory).toBeUndefined();
      expect(yield* fixture.snapshot.resolveMaintenance({ fresh: true })).toEqual({
        provider: CodexDriver.driverKind,
        packageName: null,
        update: null,
      });
      yield* Effect.yieldNow;
      expect(fixture.checks()).toBe(0);
    }).pipe(Effect.scoped),
  );

  const testIdleDisconnect = (source: "managed" | "local") =>
    Effect.gen(function* () {
      const instanceId = ProviderInstanceId.make("restored-managed-account");
      const credentials = new Map<string, Uint8Array>();
      const secrets = ServerSecretStore.ServerSecretStore.of({
        get: (key) => Effect.sync(() => Option.fromUndefinedOr(credentials.get(key))),
        set: (key, value) =>
          Effect.sync(() => {
            credentials.set(key, value);
          }),
        remove: (key) =>
          Effect.sync(() => {
            credentials.delete(key);
          }),
        create: () => Effect.die("unused"),
        getOrCreateRandom: () => Effect.die("unused"),
      });
      yield* Effect.gen(function* () {
        const store = yield* ProviderCredentialStore.make("codex-chatgpt", instanceId);
        const json = yield* encodeCredentials({
          clientId: "oaiapp_test",
          accessToken: "dummy-owned-access",
          refreshToken: "dummy-refresh",
          expiresAt: Number.MAX_SAFE_INTEGER,
          earliestRefreshAt: null,
          scopes: ["chatgpt.tokens.use.direct"],
          subject: "test-user",
          email: "account@example.test",
        });
        yield* store.set(new TextEncoder().encode(json));
        const managedDirectory = "/managed/tools/codex";
        const managedVersionDirectory = source === "managed" ? `${managedDirectory}/0.156.1` : null;
        const executable = {
          executablePath: managedVersionDirectory
            ? `${managedVersionDirectory}/bin/codex`
            : "/user/bin/codex",
          managedVersionDirectory,
          source,
          version: "0.156.1",
        };
        const installation = yield* CodexInstallation.CodexInstallation;
        const serverConfig = yield* ServerConfig.ServerConfig;
        const sharedHome = NodePath.join(serverConfig.stateDir, "shared-codex-home");
        const launches: Array<
          Parameters<CodexAdapterV2.CodexAppServerClientFactoryShape["open"]>[0]
        > = [];
        // Sign-out interrupts an account check that is still resolving the runtime.
        // Interrupt the two startup checks that way (one is the sign-in listener's);
        // the disconnect below must still refresh.
        let interruptedChecks = 0;
        const startupChecksInterrupted = yield* Deferred.make<void>();
        const acquire = () =>
          Effect.suspend(() => {
            if (interruptedChecks === 2) return Effect.succeed(executable);
            interruptedChecks += 1;
            return (
              interruptedChecks === 2
                ? Deferred.succeed(startupChecksInterrupted, undefined)
                : Effect.void
            ).pipe(Effect.andThen(Effect.interrupt));
          });
        const instance = yield* CodexDriver.create({
          instanceId,
          displayName: "Restored account",
          enabled: true,
          environment: [{ name: "OPENAI_API_KEY", value: "ambient-key", sensitive: true }],
          config: { ...CodexDriver.defaultConfig(), setupMode: "managed", homePath: sharedHome },
        }).pipe(
          Effect.provideService(
            CodexAdapterV2.CodexAppServerClientFactory,
            CodexAdapterV2.CodexAppServerClientFactory.of({
              open: (launch) =>
                Effect.sync(() => launches.push(launch)).pipe(
                  Effect.andThen(Effect.die("The fixture stops after recording the launch")),
                ),
            }),
          ),
          Effect.provideService(
            CodexInstallation.CodexInstallation,
            CodexInstallation.CodexInstallation.of({
              ...installation,
              managedDirectory,
              resolve: () => Effect.succeed(executable),
              state: Effect.succeed({
                driver: CodexDriver.driverKind,
                operationId: null,
                phase: "succeeded",
                downloadedBytes: 0,
                totalBytes: null,
                version: "0.177.3",
                installedVersion: executable.version,
                executablePath: executable.executablePath,
                source,
                canRemove: source === "managed",
                message: null,
              }),
              changes: Stream.empty,
              checkForUpdate: Effect.void,
              acquire,
            }),
          ),
          Effect.provideService(
            ChildProcessSpawner.ChildProcessSpawner,
            ChildProcessSpawner.make(() =>
              Effect.fail(
                PlatformError.badArgument({
                  module: "ChildProcessSpawner",
                  method: "spawn",
                  description: "The fixture app-server is unavailable",
                }),
              ),
            ),
          ),
        );
        const observedAccount = yield* Deferred.make<void>();
        const disconnected = yield* instance.snapshot.streamChanges.pipe(
          Stream.tap((provider) =>
            provider.auth.status === "authenticated"
              ? Deferred.succeed(observedAccount, undefined).pipe(Effect.asVoid)
              : Effect.void,
          ),
          Stream.filter((provider) => provider.auth.status === "unauthenticated"),
          Stream.runHead,
          Effect.forkScoped,
        );
        yield* Deferred.await(startupChecksInterrupted);
        const restored = yield* instance.snapshot.refresh;
        expect(restored.auth.email).toBe("account@example.test");
        if (source === "managed") {
          expect(restored.status).toBe("error");
          expect(restored.installed).toBe(true);
          expect(restored.version).toBe(executable.version);
          expect(restored.versionAdvisory?.canUpdate).toBe(true);
          expect(JSON.stringify(restored)).not.toContain(managedDirectory);
        } else {
          expect(restored.versionAdvisory).toBeUndefined();
        }
        expect(restored.runtimePaths?.homePath).toBe(sharedHome);
        expect(restored.runtimePaths?.shadowHomePath).toContain(
          `providers/codex/${instanceId}/shadow`,
        );
        yield* Deferred.await(observedAccount);
        // Sessions launch the T3-installed Codex with the account's token, not ambient credentials.
        const threadId = ThreadId.make("managed-account-thread");
        yield* instance
          .orchestrationAdapter!.openSession({
            threadId,
            providerSessionId: ProviderSessionId.make("managed-account-session"),
            modelSelection: { instanceId, model: "gpt-5.4" },
            runtimePolicy: ProviderAdapterV2RuntimePolicy.make({
              runtimeMode: "full-access",
              interactionMode: "default",
              cwd: serverConfig.stateDir,
            }),
          })
          .pipe(Effect.scoped, Effect.exit);
        expect(launches).toHaveLength(1);
        const launch = launches[0]!;
        expect(launch.settings.binaryPath).toBe(executable.executablePath);
        expect(launch.settings.launchArgs).toContain("openai_token_sharing");
        // The token reaches Codex through the token helper, never its environment.
        expect(launch.environment.ACCESS_TOKEN).toBeUndefined();
        expect(launch.settings.launchArgs).toContain("__managed-chatgpt-token");
        expect(launch.environment.OPENAI_API_KEY).toBeUndefined();
        expect(launch.environment.CODEX_HOME).toBe(launch.settings.homePath);
        const before = yield* instance.auth!.subscribe("test-owner").pipe(Stream.runHead);
        expect(Option.getOrThrow(before).phase).toBe("idle");
        yield* instance.auth!.logout(Effect.void);
        const after = Option.getOrThrow(yield* Fiber.join(disconnected));
        expect(after.auth.status).toBe("unauthenticated");
        expect(after.auth.email).toBeUndefined();
        expect(after.installed).toBe(true);
        expect(after.models).toEqual([]);
        expect(Option.isNone(yield* store.get)).toBe(true);
      }).pipe(
        Effect.provideService(ServerSecretStore.ServerSecretStore, secrets),
        Effect.provideService(
          HttpClient.HttpClient,
          HttpClient.make((request) =>
            Effect.sync(() => {
              expect([
                "https://auth.openai.com/.well-known/openid-configuration",
                "https://auth.openai.com/revoke",
                "https://api.openai.com/v1/models",
              ]).toContain(request.url);
              if (request.url.endsWith("/models"))
                return HttpClientResponse.fromWeb(request, Response.json({ models: [] }));
              return HttpClientResponse.fromWeb(
                request,
                request.url.endsWith("/revoke")
                  ? new Response(null, { status: 200 })
                  : Response.json({
                      issuer: "https://auth.openai.com",
                      authorization_endpoint: "https://auth.openai.com/api/accounts/authorize",
                      token_endpoint: "https://auth.openai.com/api/accounts/oauth/token",
                      jwks_uri: "https://auth.openai.com/jwks",
                      revocation_endpoint: "https://auth.openai.com/revoke",
                    }),
              );
            }),
          ),
        ),
      );
    }).pipe(Effect.scoped);
  it.effect.each(["managed", "local"] as const)(
    "disconnect refreshes an idle managed account on %s Codex",
    testIdleDisconnect,
  );

  it.effect.skipIf(windowsHost)(
    "uses the standalone installation's home even with separate account and shadow homes",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const tempDir = yield* fs
          .makeTempDirectoryScoped({ prefix: "t3-codex-driver-" })
          .pipe(Effect.flatMap((directory) => fs.realPath(directory)));
        const sharedHome = NodePath.join(tempDir, "codex-home");
        const shadowHome = NodePath.join(tempDir, "codex-shadow");
        const owner = NodePath.join(tempDir, "Codex install");
        const target = NodePath.join(owner, "packages", "standalone", "bin", "codex");
        const binaryPath = NodePath.join(tempDir, "codex");
        yield* fs.makeDirectory(NodePath.dirname(target), { recursive: true });
        yield* fs.writeFileString(target, "#!/bin/sh\n");
        yield* fs.chmod(target, 0o755);
        yield* fs.symlink(target, binaryPath);

        const instance = yield* CodexDriver.create({
          instanceId: ProviderInstanceId.make("codex-shadow"),
          displayName: "Codex test",
          enabled: false,
          environment: [],
          config: {
            ...CodexDriver.defaultConfig(),
            binaryPath,
            homePath: sharedHome,
            shadowHomePath: shadowHome,
          },
        });

        const capabilities = yield* instance.snapshot.resolveMaintenance();
        expect(capabilities).toMatchObject({
          commandPath: target,
          requireVerifiedLatestVersion: true,
          releaseChannel: "latest",
          latestVersion: null,
          packageName: null,
        });
        expect(capabilities.lookupLatestVersion).toBeDefined();
        expect(capabilities.update).toMatchObject({
          executable: binaryPath,
          args: ["update"],
          lockKey: "codex-native",
          env: { CODEX_HOME: owner },
        });
      }).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, noSpawn),
        Effect.scoped,
      ),
  );

  // Shadow home regressions adapted under MIT. Copyright (c) 2026 T3 Tools Inc.
  it.effect("points a shadow home's bundled marketplace at the shadow CODEX_HOME", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = NodePath;
      const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "tabs-codex-driver-" });
      const sharedHome = path.join(tempDir, "codex home");
      const shadowHome = path.join(tempDir, "codex shadow");
      const launches: Array<
        Parameters<CodexAdapterV2.CodexAppServerClientFactoryShape["open"]>[0]
      > = [];
      const instance = yield* CodexDriver.create({
        instanceId: ProviderInstanceId.make("codex-shadow"),
        displayName: "Codex test",
        enabled: false,
        environment: [{ name: "CODEX_HOME", value: sharedHome, sensitive: false }],
        config: {
          ...CodexDriver.defaultConfig(),
          shadowHomePath: shadowHome,
          launchArgs: "-c model_auto_compact_token_limit=250000",
        },
      }).pipe(
        Effect.provideService(
          CodexAdapterV2.CodexAppServerClientFactory,
          CodexAdapterV2.CodexAppServerClientFactory.of({
            open: (launch) =>
              Effect.sync(() => launches.push(launch)).pipe(
                Effect.andThen(Effect.die("The fixture stops after recording the launch")),
              ),
          }),
        ),
      );

      yield* instance
        .orchestrationAdapter!.openSession({
          threadId: ThreadId.make("shadow-home-thread"),
          providerSessionId: ProviderSessionId.make("shadow-home-session"),
          modelSelection: { instanceId: instance.instanceId, model: "gpt-5.4" },
          runtimePolicy: ProviderAdapterV2RuntimePolicy.make({
            runtimeMode: "full-access",
            interactionMode: "default",
            cwd: tempDir,
          }),
        })
        .pipe(Effect.scoped, Effect.exit);

      expect(launches).toHaveLength(1);
      const settings = launches[0]!.settings;
      expect(settings.homePath).toBe(shadowHome);
      expect(yield* fs.readLink(path.join(shadowHome, "sessions"))).toBe(
        path.join(sharedHome, "sessions"),
      );
      expect(launches[0]!.environment.CODEX_SQLITE_HOME).toBe(sharedHome);
      const bundledSource = path.join(shadowHome, ".tmp", "bundled-marketplaces", "openai-bundled");
      expect(codexAppServerArgs(settings.launchArgs)).toEqual([
        "app-server",
        "-c",
        `marketplaces.openai-bundled.source=${JSON.stringify(bundledSource)}`,
        "-c",
        "model_auto_compact_token_limit=250000",
      ]);
    }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, noSpawn), Effect.scoped),
  );

  it.effect("uses each instance's environment CODEX_HOME for continuation", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = NodePath;
      const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "tabs-codex-driver-" });
      for (const [index, account] of ["work", "personal", "work "].entries()) {
        const codexHome = path.join(tempDir, account);
        const instance = yield* CodexDriver.create({
          instanceId: ProviderInstanceId.make(`account-${index}`),
          displayName: account,
          enabled: false,
          environment: [{ name: "CODEX_HOME", value: codexHome, sensitive: false }],
          config: CodexDriver.defaultConfig(),
        });
        expect(instance.continuationIdentity.continuationKey).toBe(`codex:home:${codexHome}`);
      }
    }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, noSpawn)),
  );

  it.effect("stays manual-only when the configured executable does not exist", () =>
    Effect.gen(function* () {
      const instance = yield* CodexDriver.create({
        instanceId: ProviderInstanceId.make("codex-missing"),
        displayName: "Codex test",
        enabled: false,
        environment: [],
        config: {
          ...CodexDriver.defaultConfig(),
          binaryPath: NodePath.join(NodeOS.tmpdir(), "t3-codex-missing", "codex"),
        },
      });
      expect((yield* instance.snapshot.resolveMaintenance()).update).toBeNull();
    }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, noSpawn), Effect.scoped),
  );

  for (const fixture of [
    {
      name: "leaves mise npm-backend installations manual-only",
      installSegments: ["mise", "installs", "npm-openai-codex", "0.110.0"],
      npmOwned: false,
    },
    {
      name: "leaves mise tool aliases backed by npm manual-only",
      installSegments: ["mise", "installs", "codex", "0.110.0"],
      npmOwned: false,
    },
    {
      name: "keeps npm updates for globals in a mise Node installation",
      installSegments: ["mise", "installs", "node", "24.0.0"],
      npmOwned: true,
    },
    {
      name: "keeps npm updates for ordinary global installations",
      installSegments: ["npm-global"],
      npmOwned: true,
    },
  ] as const) {
    it.effect.skipIf(windowsHost)(fixture.name, () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const tempDir = yield* fs
          .makeTempDirectoryScoped({ prefix: "t3-codex-installer-" })
          .pipe(Effect.flatMap((directory) => fs.realPath(directory)));
        const installPath = NodePath.join(tempDir, ...fixture.installSegments);
        const realBinaryPath = NodePath.join(
          installPath,
          "lib",
          "node_modules",
          "@openai",
          "codex",
          "bin",
          "codex.js",
        );
        const binaryPath = NodePath.join(tempDir, "bin", "codex");
        yield* fs.makeDirectory(NodePath.dirname(realBinaryPath), { recursive: true });
        yield* fs.makeDirectory(NodePath.dirname(binaryPath), { recursive: true });
        yield* fs.writeFileString(realBinaryPath, "#!/bin/sh\n");
        yield* fs.chmod(realBinaryPath, 0o755);
        yield* fs.symlink(realBinaryPath, binaryPath);

        const instance = yield* CodexDriver.create({
          instanceId: ProviderInstanceId.make("codex-installer"),
          displayName: "Codex installer test",
          enabled: false,
          environment: [],
          config: {
            ...CodexDriver.defaultConfig(),
            binaryPath,
            homePath: NodePath.join(tempDir, "codex-home"),
          },
        });

        const update = (yield* instance.snapshot.resolveMaintenance()).update;
        if (fixture.npmOwned) {
          expect(update).toMatchObject({
            executable: "npm",
            args: [
              "install",
              "-g",
              "--prefix",
              installPath,
              "--allow-scripts=@openai/codex",
              "@openai/codex@latest",
            ],
          });
        } else {
          expect(update).toBeNull();
        }
      }).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, noSpawn),
        Effect.scoped,
      ),
    );
  }

  for (const layout of ["direct", "wrapper"] as const) {
    it.effect.skipIf(windowsHost)(`leaves a mise ${layout} installation manual-only`, () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const tempDir = yield* fs
          .makeTempDirectoryScoped({ prefix: `t3-codex-mise-${layout}-` })
          .pipe(Effect.flatMap((directory) => fs.realPath(directory)));
        const binaryPath =
          layout === "direct"
            ? NodePath.join(tempDir, "mise", "installs", "codex", "0.110.0", "codex")
            : NodePath.join(tempDir, "omarchy", "bin", "codex");
        yield* fs.makeDirectory(NodePath.dirname(binaryPath), { recursive: true });
        yield* fs.writeFileString(
          binaryPath,
          layout === "direct"
            ? "#!/bin/sh\n"
            : '#!/bin/sh\nmise use -g --quiet "codex" || exit 1\nexec mise x "codex" -- "codex" "$@"\n',
        );
        yield* fs.chmod(binaryPath, 0o755);

        const instance = yield* CodexDriver.create({
          instanceId: ProviderInstanceId.make(`codex-mise-${layout}`),
          displayName: "Codex mise test",
          enabled: false,
          environment: [],
          config: {
            ...CodexDriver.defaultConfig(),
            binaryPath,
            homePath: NodePath.join(tempDir, "codex-home"),
          },
        });

        expect((yield* instance.snapshot.resolveMaintenance()).update).toBeNull();
      }).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, noSpawn),
        Effect.scoped,
      ),
    );
  }

  it.effect.each([
    {
      name: "conventional shim",
      dataRoot: "mise",
      commandName: "codex",
      version: "0.153.4",
      nodeFirst: false,
    },
    {
      name: "custom data directory",
      dataRoot: "custom-tool-data",
      commandName: "codex",
      version: "0.153.4",
      nodeFirst: false,
    },
    {
      name: "renamed configured command",
      dataRoot: "mise",
      commandName: "custom-codex",
      version: "0.153.4",
      nodeFirst: false,
    },
    {
      name: "outdated provider",
      dataRoot: "mise",
      commandName: "codex",
      version: "0.153.3",
      nodeFirst: false,
    },
    {
      name: "npm before shim",
      dataRoot: "mise",
      commandName: "codex",
      version: "0.153.4",
      nodeFirst: true,
    },
  ])(
    "does not mistake Homebrew mise for Codex's installer: $name",
    (fixture) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const tempDir = yield* fs
          .makeTempDirectoryScoped({ prefix: "t3-codex-mise-shim-" })
          .pipe(Effect.flatMap((directory) => fs.realPath(directory)));
        const brewPrefix = NodePath.join(tempDir, "homebrew");
        const brewPath = NodePath.join(brewPrefix, "bin", "brew");
        const misePath = NodePath.join(brewPrefix, "Cellar", "mise", "2026.9.1", "bin", "mise");
        const shimDir = NodePath.join(tempDir, fixture.dataRoot, "shims");
        const npmPrefix = NodePath.join(tempDir, "mise", "installs", "node", "24.13.0");
        const npmBin = NodePath.join(npmPrefix, "bin");
        const npmEntry = NodePath.join(
          npmPrefix,
          "lib",
          "node_modules",
          "@openai",
          "codex",
          "bin",
          "codex.js",
        );
        for (const file of [brewPath, misePath, npmEntry]) {
          yield* fs.makeDirectory(NodePath.dirname(file), { recursive: true });
          yield* fs.writeFileString(file, "#!/bin/sh\n");
          yield* fs.chmod(file, 0o755);
        }
        yield* fs.makeDirectory(shimDir, { recursive: true });
        yield* fs.makeDirectory(npmBin, { recursive: true });
        yield* fs.symlink(misePath, NodePath.join(shimDir, fixture.commandName));
        yield* fs.symlink(npmEntry, NodePath.join(npmBin, fixture.commandName));
        const lookupPath = [
          ...(fixture.nodeFirst ? [npmBin, shimDir] : [shimDir, npmBin]),
          NodePath.dirname(brewPath),
        ].join(NodePath.delimiter);
        const probes: Array<ReadonlyArray<string>> = [];
        const metadataSpawner = ChildProcessSpawner.make((command) => {
          if (!ChildProcess.isStandardCommand(command) || command.command !== brewPath) {
            return Effect.die("Provider resolution must not execute a provider or updater");
          }
          probes.push(command.args);
          const stdout =
            command.args[0] === "--prefix"
              ? brewPrefix
              : JSON.stringify({ formulae: [{ versions: { stable: "2026.9.1" } }] });
          return Effect.succeed(
            ChildProcessSpawner.makeHandle({
              pid: ChildProcessSpawner.ProcessId(1),
              exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
              isRunning: Effect.succeed(false),
              kill: () => Effect.void,
              unref: Effect.succeed(Effect.void),
              stdin: Sink.drain,
              stdout: Stream.encodeText(Stream.make(stdout)),
              stderr: Stream.empty,
              all: Stream.empty,
              getInputFd: () => Sink.drain,
              getOutputFd: () => Stream.empty,
            }),
          );
        });
        const instance = yield* CodexDriver.create({
          instanceId: ProviderInstanceId.make("codex-mise-shim"),
          displayName: "Codex shim test",
          enabled: false,
          environment: [{ name: "PATH", value: lookupPath, sensitive: false }],
          config: {
            ...CodexDriver.defaultConfig(),
            binaryPath: fixture.commandName,
            homePath: NodePath.join(tempDir, "codex-home"),
          },
        }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, metadataSpawner));
        const capabilities = yield* instance.snapshot.resolveMaintenance();
        // This test covers owner selection, without a package manager on the fixture PATH.
        // An npm-owned release requires an actual installer check, never a public cache hit.
        const latestVersion = yield* resolveLatestProviderVersion(capabilities).pipe(
          Effect.provideService(
            ProviderVersionCache,
            new Map([
              ["npm:@openai/codex", { expiresAt: Number.MAX_SAFE_INTEGER, version: "0.153.4" }],
            ]),
          ),
        );
        expect(probes).toEqual([]);
        expect(latestVersion).toBeNull();
        expect(
          createProviderVersionAdvisory({
            driver: CodexDriver.driverKind,
            currentVersion: fixture.version,
            latestVersion,
            maintenanceCapabilities: capabilities,
          }),
        ).toMatchObject({
          status: "unknown",
          currentVersion: fixture.version,
          latestVersion: null,
          canUpdate: false,
        });
        if (fixture.nodeFirst) {
          expect(capabilities.update).toMatchObject({
            executable: "npm",
            args: expect.arrayContaining([
              "--prefix",
              yield* fs.realPath(npmPrefix),
              "@openai/codex@latest",
            ]),
          });
        } else {
          expect(capabilities.update).toBeNull();
        }
      }).pipe(Effect.scoped),
    { skip: windowsHost },
  );
});

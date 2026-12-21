import {
  DroidSettings,
  ProviderDriverKind,
  type ProviderOptionDescriptor,
  type ServerProvider,
} from "@tabs/contracts";
import { settingsSecretLiteral } from "@tabs/contracts";
import { HostProcessEnvironment } from "@tabs/shared/hostProcess";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import { HttpClient } from "effect/unstable/http";
import { ChildProcessSpawner } from "effect/unstable/process";
import { createModelCapabilities } from "@tabs/shared/model";

import { ServerConfig } from "../../config.ts";
import { DroidAdapterV2Driver } from "../../orchestration-v2/Adapters/DroidAdapterV2.ts";
import { expandHomePathWith } from "../../pathExpansion.ts";
import { makeUnsupportedTextGeneration } from "../../textGeneration/UnsupportedTextGeneration.ts";
import { ProviderDriverError } from "../Errors.ts";
import { makeDroidAdapter } from "../Layers/DroidAdapter.ts";
import { checkDroidProviderStatus } from "../Layers/DroidProvider.ts";
import { ProviderEventLoggers } from "../Layers/ProviderEventLoggers.ts";
import { ProviderRuntimeGeneration } from "../ProviderRuntimeGeneration.ts";
import { makeManagedServerProvider } from "../makeManagedServerProvider.ts";
import {
  defaultProviderContinuationIdentity,
  makeProviderInstanceCapabilities,
  type ProviderDriver,
  type ProviderInstance,
} from "../ProviderDriver.ts";
import type { ServerProviderDraft } from "../providerSnapshot.ts";
import { mergeProviderInstanceEnvironment } from "../ProviderInstanceEnvironment.ts";
import { resolveHomebrew } from "../providerHomebrew.ts";
import { resolveMiseOwner, systemPackageOwner } from "../providerLauncherOwner.ts";
import type { ProviderMaintenanceCapabilitiesResolver as SynchronousResolver } from "../providerMaintenance.ts";
import {
  enrichProviderSnapshotWithVersionAdvisory,
  makeInstalledProviderMaintenance,
  makeProviderMaintenanceCapabilities,
  normalizeCommandPath,
  resolveProviderMaintenanceCapabilitiesEffect,
  type ProviderMaintenanceCapabilitiesResolver,
} from "../providerMaintenance.modern.ts";
import { makeVersionAdvisorySettings } from "../providerUpdateSettings.ts";

const decodeDroidSettings = Schema.decodeSync(DroidSettings);

const DRIVER_KIND = "droid" as ProviderDriverKind;
const SNAPSHOT_REFRESH_INTERVAL = Duration.minutes(5);
const isDroidNativeCommandPath = (commandPath: string) => {
  const normalized = normalizeCommandPath(commandPath);
  return (
    normalized.endsWith("/.local/bin/droid") ||
    normalized.endsWith("/appdata/local/droid/bin/droid.exe")
  );
};

// Factory's standalone installer has no verified npm package or registry feed.
const droidMaintenance: ProviderMaintenanceCapabilitiesResolver = {
  resolve: Effect.fn("DroidDriver.resolveOwner")(function* (context) {
    const manual = { provider: DRIVER_KIND, packageName: null, update: null, latestVersion: null };
    if (!context) return manual;
    const { realCommandPath, resolvedCommandPath, platform } = context;
    if (
      [realCommandPath, resolvedCommandPath].some((file) =>
        normalizeCommandPath(file).includes("/node_modules/"),
      ) ||
      (yield* resolveMiseOwner(manual, undefined, context)) ||
      (yield* systemPackageOwner(manual, context))
    )
      return manual;
    const brew = yield* resolveHomebrew(context, DRIVER_KIND, null);
    if (brew) return brew;
    if (!isDroidNativeCommandPath(realCommandPath)) return manual;
    const path = yield* Path.Path;
    const root = path.resolve(realCommandPath, "../../..");
    return makeProviderMaintenanceCapabilities({
      ...manual,
      updateExecutable: realCommandPath,
      updateArgs: ["update"],
      updateLockKey: "droid-native",
      platform,
      env:
        platform === "win32"
          ? { LOCALAPPDATA: root, USERPROFILE: path.resolve(root, "../..") }
          : { HOME: root },
    });
  }),
};

// Keep the synchronous command preview for older callers. Live updates always
// resolve the actual executable and check the Homebrew prefix first.
export const DROID_MAINTENANCE: SynchronousResolver = {
  resolveEffect: (options) =>
    resolveProviderMaintenanceCapabilitiesEffect(droidMaintenance, options),
  resolve: (options) => {
    const file =
      options?.realCommandPath ?? options?.resolvedCommandPath ?? options?.binaryPath?.trim() ?? "";
    const owner = { provider: DRIVER_KIND, packageName: "droid" };
    const native =
      isDroidNativeCommandPath(file) && !normalizeCommandPath(file).includes("/node_modules/");
    const brew = /^(?:\/opt\/homebrew|\/usr\/local)\/bin\/droid$/u.test(file);
    if (!native && !brew) return { ...owner, update: null };
    return makeProviderMaintenanceCapabilities({
      ...owner,
      updateExecutable: native ? file : "brew",
      updateArgs: native ? ["update"] : ["upgrade", "droid"],
      updateLockKey: native ? "droid-native" : "homebrew",
      ...(options?.platform ? { platform: options.platform } : {}),
    });
  },
};

export type DroidDriverEnv =
  | ChildProcessSpawner.ChildProcessSpawner
  | FileSystem.FileSystem
  | HttpClient.HttpClient
  | Path.Path
  | ProviderEventLoggers
  | ServerConfig;

const withInstanceIdentity =
  (input: {
    readonly instanceId: ProviderInstance["instanceId"];
    readonly displayName: string | undefined;
    readonly accentColor: string | undefined;
    readonly continuationGroupKey: string;
  }) =>
  (snapshot: ServerProviderDraft): ServerProvider => ({
    ...snapshot,
    instanceId: input.instanceId,
    driver: DRIVER_KIND,
    ...(input.displayName ? { displayName: input.displayName } : {}),
    ...(input.accentColor ? { accentColor: input.accentColor } : {}),
    continuation: { groupKey: input.continuationGroupKey },
  });

export const DroidDriver: ProviderDriver<DroidSettings, any> = {
  driverKind: DRIVER_KIND,
  metadata: {
    displayName: "Factory Droid",
    supportsMultipleInstances: true,
  },
  configSchema: DroidSettings,
  defaultConfig: (): DroidSettings => decodeDroidSettings({}),
  create: ({ instanceId, displayName, accentColor, environment, enabled, config }) =>
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const httpClient = yield* HttpClient.HttpClient;
      const eventLoggers = yield* ProviderEventLoggers;
      const processEnv = mergeProviderInstanceEnvironment(
        environment,
        yield* HostProcessEnvironment,
      );
      const continuationIdentity = defaultProviderContinuationIdentity({
        driverKind: DRIVER_KIND,
        instanceId,
      });
      const stampIdentity = withInstanceIdentity({
        instanceId,
        displayName,
        accentColor,
        continuationGroupKey: continuationIdentity.continuationKey,
      });
      const effectiveConfig = {
        ...config,
        enabled,
        binaryPath: expandHomePathWith(config.binaryPath.trim() || "droid", yield* Path.Path),
      } satisfies DroidSettings;
      const resolveMaintenance = yield* makeInstalledProviderMaintenance(droidMaintenance, {
        binaryPath: effectiveConfig.binaryPath,
        env: processEnv,
      });

      const advertisedModelsRef = yield* Ref.make<ReadonlySet<string>>(new Set());
      const checkHealth: Effect.Effect<ServerProvider> = checkDroidProviderStatus(
        effectiveConfig,
        processEnv,
      ).pipe(
        Effect.map(stampIdentity),
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      );
      const adapter = yield* makeDroidAdapter(effectiveConfig, {
        environment: processEnv,
        ...(eventLoggers.native ? { nativeEventLogger: eventLoggers.native } : {}),
        instanceId,
        isModelAdvertised: (modelId) =>
          Ref.get(advertisedModelsRef).pipe(Effect.map((models) => models.has(modelId))),
      });
      const checkProvider: Effect.Effect<ServerProvider> = checkHealth.pipe(
        Effect.flatMap((health) =>
          health.installed && adapter.listModels
            ? adapter.listModels({ binaryPath: effectiveConfig.binaryPath }).pipe(
                Effect.map((catalog) => {
                  const { message, ...healthWithoutMessage } = health;
                  void message;
                  return {
                    ...healthWithoutMessage,
                    status: "ready" as const,
                    auth: settingsSecretLiteral(effectiveConfig.apiKey).trim()
                      ? {
                          status: "authenticated" as const,
                          type: "apiKey",
                          label: "Factory API Key (usage-based)",
                        }
                      : {
                          status: "authenticated" as const,
                          type: "account",
                          label: "Factory paired account",
                        },
                    models: catalog.models.map((model) => ({
                      slug: model.slug,
                      name: model.name,
                      isCustom: false,
                      capabilities: createModelCapabilities({
                        optionDescriptors:
                          (model.optionDescriptors as
                            | ReadonlyArray<ProviderOptionDescriptor>
                            | undefined) ?? [],
                      }),
                    })),
                    catalogStatus: "ready" as const,
                    catalogSource: catalog.source ?? "droid-acp",
                    catalogCheckedAt: new Date().toISOString(),
                  } satisfies ServerProvider;
                }),
                Effect.orElseSucceed(
                  () =>
                    ({
                      ...health,
                      status: "warning" as const,
                      auth: { status: "unauthenticated" as const },
                      message:
                        "Factory Droid did not authenticate through ACP. Run `droid` to pair this device, then retry.",
                      models: [],
                      catalogStatus: "failed" as const,
                      catalogSource: "droid-acp",
                      catalogCheckedAt: new Date().toISOString(),
                    }) satisfies ServerProvider,
                ),
              )
            : Effect.succeed<ServerProvider>({ ...health, models: [] }),
        ),
        Effect.tap((provider) =>
          Ref.set(advertisedModelsRef, new Set(provider.models.map((model) => model.slug))),
        ),
      );
      const textGeneration = makeUnsupportedTextGeneration("Factory Droid");

      const snapshot = yield* makeManagedServerProvider({
        ...(yield* makeVersionAdvisorySettings(effectiveConfig)),
        resolveMaintenance,
        // Starting the server must not wait for the full probe: enumerating a Droid's
        // models launches its agent and makes dozens of ACP round trips (seconds), and
        // the HTTP listener and the whole UI sit behind provider construction. Begin
        // from the cheap health check; the forced refresh that follows fills in models.
        initialSnapshot: () =>
          checkHealth.pipe(Effect.map((health) => ({ ...health, models: [] }))),
        checkProvider,
        enrichSnapshot: ({ settings, snapshot, publishSnapshot }) =>
          resolveMaintenance().pipe(
            Effect.flatMap((capabilities) =>
              enrichProviderSnapshotWithVersionAdvisory(snapshot, capabilities, settings),
            ),
            Effect.provideService(HttpClient.HttpClient, httpClient),
            Effect.flatMap((enrichedSnapshot) => publishSnapshot(enrichedSnapshot)),
          ),
        refreshInterval: SNAPSHOT_REFRESH_INTERVAL,
      }).pipe(
        Effect.mapError(
          (cause) =>
            new ProviderDriverError({
              driver: DRIVER_KIND,
              instanceId,
              detail: `Failed to build Droid snapshot: ${cause.message ?? String(cause)}`,
              cause,
            }),
        ),
      );

      const generation = yield* ProviderRuntimeGeneration;
      const orchestrationAdapter =
        generation === "v2"
          ? yield* DroidAdapterV2Driver.create({
              instanceId,
              displayName,
              accentColor,
              environment,
              enabled,
              config: effectiveConfig,
            }).pipe(
              Effect.mapError(
                (cause) =>
                  new ProviderDriverError({
                    driver: DRIVER_KIND,
                    instanceId,
                    detail: `Failed to build Droid orchestration adapter: ${cause.message ?? String(cause)}`,
                    cause,
                  }),
              ),
            )
          : undefined;

      return {
        instanceId,
        driverKind: DRIVER_KIND,
        continuationIdentity,
        displayName,
        accentColor,
        enabled,
        capabilities: makeProviderInstanceCapabilities({
          modelDiscovery: "runtime",
          agentSessions: "supported",
          textGeneration: "unsupported",
          structuredGeneration: "unsupported",
          login: "supported",
          logout: "supported",
          accountSwitch: "supported",
          installation: "external",
        }),
        lifecycle: {
          actions: [
            { kind: "login", command: "droid", external: false },
            { kind: "logout", command: "droid logout", external: false },
            { kind: "switch-account", command: "droid logout && droid", external: false },
          ],
        },
        snapshot,
        adapter,
        textGeneration,
        ...(orchestrationAdapter === undefined ? {} : { orchestrationAdapter }),
      } satisfies ProviderInstance;
    }),
};

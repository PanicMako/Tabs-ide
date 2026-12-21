/**
 * KiloDriver — `ProviderDriver` for the Kilo runtime.
 *
 * Reuses the OpenCode runtime protocol engine with Kilo-specific binary and settings.
 *
 * @module provider/Drivers/KiloDriver
 */
import { KiloSettings, ProviderDriverKind, type ServerProvider } from "@tabs/contracts";
import { HostProcessEnvironment } from "@tabs/shared/hostProcess";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { HttpClient } from "effect/unstable/http";
import { ChildProcessSpawner } from "effect/unstable/process";

import { makeOpenCodeTextGeneration } from "../../textGeneration/OpenCodeTextGeneration.ts";
import { ServerConfig } from "../../config.ts";
import { KiloAdapterV2Driver } from "../../orchestration-v2/Adapters/KiloAdapterV2.ts";
import { expandHomePathWith } from "../../pathExpansion.ts";
import { ProviderDriverError } from "../Errors.ts";
import { makeOpenCodeAdapter } from "../Layers/OpenCodeAdapter.ts";
import { checkKiloProviderStatus, makePendingKiloProvider } from "../Layers/KiloProvider.ts";
import { ProviderEventLoggers } from "../Layers/ProviderEventLoggers.ts";
import { ProviderRuntimeGeneration } from "../ProviderRuntimeGeneration.ts";
import { makeManagedServerProvider } from "../makeManagedServerProvider.ts";
import { makeVersionAdvisorySettings } from "../providerUpdateSettings.ts";
import { OpenCodeRuntime } from "../opencodeRuntime.ts";
import {
  defaultProviderContinuationIdentity,
  makeExternalCliLifecycle,
  makeProviderInstanceCapabilities,
  type ProviderDriver,
  type ProviderInstance,
} from "../ProviderDriver.ts";
import type { ServerProviderDraft } from "../providerSnapshot.ts";
import { mergeProviderInstanceEnvironment } from "../ProviderInstanceEnvironment.ts";
import {
  enrichProviderSnapshotWithVersionAdvisory,
  makeInstalledProviderMaintenance,
  normalizeCommandPath,
  resolvePackageManagedProviderMaintenance,
  type ProviderMaintenanceCapabilitiesResolver,
} from "../providerMaintenance.modern.ts";

const decodeKiloSettings = Schema.decodeSync(KiloSettings);

const DRIVER_KIND = "kilo" as ProviderDriverKind;
const SNAPSHOT_REFRESH_INTERVAL = Duration.minutes(5);

function isKiloNativeCommandPath(commandPath: string): boolean {
  const normalized = normalizeCommandPath(commandPath);
  return normalized.endsWith("/.kilo/bin/kilo") || normalized.endsWith("/.kilo/bin/kilo.exe");
}

const kiloMaintenance: ProviderMaintenanceCapabilitiesResolver = {
  resolve: Effect.fn("KiloDriver.resolveOwner")(function* (context) {
    const manual = { provider: DRIVER_KIND, packageName: null, update: null, latestVersion: null };
    if (!context) return manual;
    // A link in ~/.kilo/bin can point to a package manager or an unrelated binary.
    const path = yield* Path.Path;
    const home = path.resolve(context.realCommandPath, "../../..");
    const owner = yield* resolvePackageManagedProviderMaintenance(
      {
        provider: DRIVER_KIND,
        npmPackageName: "@kilocode/cli",
        nativeUpdate: isKiloNativeCommandPath(context.realCommandPath)
          ? {
              args: ["upgrade"],
              env: context.platform === "win32" ? { USERPROFILE: home } : { HOME: home },
            }
          : null,
      },
      context,
    );
    return owner.update ? owner : manual;
  }),
};

export type KiloDriverEnv =
  | ChildProcessSpawner.ChildProcessSpawner
  | FileSystem.FileSystem
  | HttpClient.HttpClient
  | OpenCodeRuntime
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

export const KiloDriver: ProviderDriver<KiloSettings, any> = {
  driverKind: DRIVER_KIND,
  metadata: {
    displayName: "Kilo",
    supportsMultipleInstances: true,
  },
  configSchema: KiloSettings,
  defaultConfig: (): KiloSettings => decodeKiloSettings({}),
  create: ({ instanceId, displayName, accentColor, environment, enabled, config }) =>
    Effect.gen(function* () {
      const openCodeRuntime = yield* OpenCodeRuntime;
      const serverConfig = yield* ServerConfig;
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
        binaryPath: expandHomePathWith(config.binaryPath.trim() || "kilo", yield* Path.Path),
      } satisfies KiloSettings;
      const resolveMaintenance = yield* makeInstalledProviderMaintenance(kiloMaintenance, {
        // External servers are provisioned independently of any local CLI.
        binaryPath: effectiveConfig.serverUrl.trim() ? null : effectiveConfig.binaryPath,
        env: processEnv,
      });

      const adapter = yield* makeOpenCodeAdapter(effectiveConfig, {
        instanceId,
        environment: processEnv,
        provider: DRIVER_KIND,
        runtimeEventSource: "kilo.sdk.event",
        turnIdPrefix: "kilo-turn",
        ...(eventLoggers.native ? { nativeEventLogger: eventLoggers.native } : {}),
      });
      const textGeneration = yield* makeOpenCodeTextGeneration(effectiveConfig, processEnv, "kilo");

      const checkProvider = checkKiloProviderStatus(
        effectiveConfig,
        serverConfig.cwd,
        processEnv,
      ).pipe(Effect.map(stampIdentity), Effect.provideService(OpenCodeRuntime, openCodeRuntime));

      const snapshot = yield* makeManagedServerProvider({
        ...(yield* makeVersionAdvisorySettings(effectiveConfig)),
        resolveMaintenance,
        initialSnapshot: (settings) =>
          makePendingKiloProvider(settings.provider).pipe(Effect.map(stampIdentity)),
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
              detail: `Failed to build Kilo snapshot: ${cause.message ?? String(cause)}`,
              cause,
            }),
        ),
      );

      const generation = yield* ProviderRuntimeGeneration;
      const orchestrationAdapter =
        generation === "v2"
          ? yield* KiloAdapterV2Driver.create({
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
                    detail: `Failed to build Kilo orchestration adapter: ${cause.message ?? String(cause)}`,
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
          textGeneration: "supported",
          structuredGeneration: "supported",
          login: "external",
          logout: "external",
          accountSwitch: "external",
          installation: "external",
        }),
        lifecycle: makeExternalCliLifecycle([
          { kind: "login", command: "kilo auth login" },
          { kind: "logout", command: "kilo auth logout" },
          { kind: "switch-account", command: "kilo auth logout && kilo auth login" },
        ]),
        snapshot,
        adapter,
        textGeneration,
        ...(orchestrationAdapter === undefined ? {} : { orchestrationAdapter }),
      } satisfies ProviderInstance;
    }),
};

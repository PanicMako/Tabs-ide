// Native maintenance adapted from T3 Code. Copyright (c) 2026 T3 Tools Inc. (MIT).
/**
 * MuseDriver — `ProviderDriver` for Muse Code, composing the Muse Session
 * Protocol adapter (`provider/muse/adapter.ts`) and its status probe.
 *
 * Muse keeps its sessions and login in the user's own home, so continuation
 * identity uses the default instance grouping. Muse has no headless text
 * generation entry point here, so git writing uses the configured writer.
 */
import { MuseSettings, ProviderDriverKind, type ServerProvider } from "@tabs/contracts";
import { HostProcessEnvironment } from "@tabs/shared/hostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { HttpClient } from "effect/unstable/http";
import { ChildProcessSpawner } from "effect/unstable/process";

import * as BackgroundPolicy from "../../background/BackgroundPolicy.ts";
import * as ServerConfig from "../../config.ts";
import * as IdAllocator from "../../orchestration-v2/IdAllocator.ts";
import { expandHomePath } from "../../os-jank.ts";
import * as ServerSettings from "../../serverSettings.ts";
import { makeUnsupportedTextGeneration } from "../../textGeneration/UnsupportedTextGeneration.ts";
import { ProviderDriverError } from "../Errors.ts";
import { ProviderEventLoggers } from "../Layers/ProviderEventLoggers.ts";
import { makeManagedServerProvider } from "../makeManagedServerProvider.ts";
import { makeMuseAdapterV2 } from "../muse/adapter.ts";
import { latestMuseVersion, manualMuseMaintenance, museMaintenance } from "../muse/maintenance.ts";
import { makeMuseEnvironment } from "../muse/sdk.ts";
import { checkMuseProviderStatus, makePendingMuseProvider } from "../muse/status.ts";
import {
  defaultProviderContinuationIdentity,
  type ProviderDriver,
  type ProviderInstance,
} from "../ProviderDriver.ts";
import type { ServerProviderDraft } from "../providerSnapshot.ts";
import { mergeProviderInstanceEnvironment } from "../ProviderInstanceEnvironment.ts";
import {
  enrichProviderSnapshotWithVersionAdvisory,
  makeCachedProviderMaintenanceResolution,
  resolveProviderMaintenanceCapabilitiesEffect,
} from "../providerMaintenance.modern.ts";
import { makeReleaseLookup } from "../providerReleaseLookup.ts";
import { makeVersionAdvisorySettings } from "../providerUpdateSettings.ts";

const DRIVER_KIND = ProviderDriverKind.make("muse");
const decodeMuseSettings = Schema.decodeSync(MuseSettings);

export type MuseDriverEnv =
  | BackgroundPolicy.BackgroundPolicy
  | ChildProcessSpawner.ChildProcessSpawner
  | FileSystem.FileSystem
  | HttpClient.HttpClient
  | IdAllocator.IdAllocatorV2
  | Path.Path
  | ProviderEventLoggers
  | ServerConfig.ServerConfig
  | ServerSettings.ServerSettingsService;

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

export const MuseDriver: ProviderDriver<MuseSettings, MuseDriverEnv> = {
  driverKind: DRIVER_KIND,
  metadata: { displayName: "Muse Code", supportsMultipleInstances: true },
  configSchema: MuseSettings,
  defaultConfig: (): MuseSettings => decodeMuseSettings({}),
  create: ({ instanceId, displayName, accentColor, environment, enabled, config }) =>
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { cwd } = yield* ServerConfig.ServerConfig;
      const httpClient = yield* HttpClient.HttpClient;
      const eventLoggers = yield* ProviderEventLoggers;
      const hostEnvironment = yield* HostProcessEnvironment;
      // Drop an inherited META_API_KEY so Muse uses its login; an instance value still wins.
      const processEnvironment = {
        ...mergeProviderInstanceEnvironment(environment, makeMuseEnvironment(hostEnvironment)),
        MUSE_NO_AUTO_UPDATE: "1",
        MUSE_SYNC_UPDATE: "0",
      };
      const binaryPath = yield* expandHomePath(config.binaryPath).pipe(
        Effect.provideService(Path.Path, path),
      );
      const effectiveConfig = { ...config, enabled, binaryPath } satisfies MuseSettings;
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

      const snapshotSettings = yield* makeVersionAdvisorySettings(effectiveConfig);
      const resolveInstallation = yield* makeCachedProviderMaintenanceResolution(
        resolveProviderMaintenanceCapabilitiesEffect(museMaintenance, {
          binaryPath,
          env: processEnvironment,
        }).pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, path),
        ),
      );
      const readRelease = yield* makeReleaseLookup(
        latestMuseVersion(processEnvironment).pipe(
          Effect.provideService(HttpClient.HttpClient, httpClient),
        ),
      );
      // Session gates only need local installation identity. A status check uses the
      // cached channel, and an explicit update must re-read both launcher and release.
      const maintenance = Effect.fn("MuseDriver.maintenance")(function* (
        lookup: "identity" | "check" | "fresh",
      ) {
        if (!enabled) return manualMuseMaintenance;
        const fresh = lookup === "fresh";
        const resolved = yield* resolveInstallation({ fresh });
        if (!resolved.update) return resolved;
        const manual = { ...resolved, update: null, latestVersion: null };
        if (!(yield* snapshotSettings.getSettings).enableProviderUpdateChecks) return manual;
        if (lookup === "identity") return resolved;
        const latestVersion = yield* readRelease(fresh);
        if (!(yield* snapshotSettings.getSettings).enableProviderUpdateChecks) return manual;
        return { ...resolved, latestVersion };
      });
      const snapshot = yield* makeManagedServerProvider({
        ...snapshotSettings,
        resolveMaintenance: (options) => maintenance(options?.fresh ? "fresh" : "identity"),
        initialSnapshot: (settings) =>
          makePendingMuseProvider(settings.provider).pipe(Effect.map(stampIdentity)),
        checkProvider: checkMuseProviderStatus(effectiveConfig, processEnvironment, cwd).pipe(
          Effect.map(stampIdentity),
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, path),
        ),
        enrichSnapshot: ({ settings, snapshot: current, publishSnapshot }) =>
          Effect.gen(function* () {
            const capabilities =
              settings.enableProviderUpdateChecks &&
              current.enabled &&
              current.installed &&
              current.version
                ? yield* maintenance("check")
                : manualMuseMaintenance;
            const enriched = yield* enrichProviderSnapshotWithVersionAdvisory(
              current,
              capabilities,
              {
                enableProviderUpdateChecks: settings.enableProviderUpdateChecks,
              },
            ).pipe(Effect.provideService(HttpClient.HttpClient, httpClient));
            yield* publishSnapshot(enriched);
          }),
      }).pipe(
        Effect.mapError(
          (cause) =>
            new ProviderDriverError({
              driver: DRIVER_KIND,
              instanceId,
              detail: "Failed to build Muse Code snapshot.",
              cause,
            }),
        ),
      );

      const orchestrationAdapter = yield* makeMuseAdapterV2({
        instanceId,
        settings: effectiveConfig,
        environment: processEnvironment,
        modelCatalog: snapshot.getSnapshot.pipe(Effect.map((current) => current.models)),
        ...(eventLoggers.native ? { nativeEventLogger: eventLoggers.native } : {}),
      });

      return {
        instanceId,
        driverKind: DRIVER_KIND,
        continuationIdentity,
        displayName,
        accentColor,
        enabled,
        snapshot,
        orchestrationAdapter,
        textGeneration: makeUnsupportedTextGeneration("Muse Code"),
      } satisfies ProviderInstance;
    }),
};

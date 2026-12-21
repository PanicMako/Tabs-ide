// Update advisory wiring adapted from T3 Code, Copyright (c) 2026 T3 Tools Inc. (MIT).
import { FxSettings } from "@tabs/contracts";
import { HostProcessEnvironment } from "@tabs/shared/hostProcess";
import * as Crypto from "effect/Crypto";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { HttpClient } from "effect/unstable/http";
import { ChildProcessSpawner } from "effect/unstable/process";

import * as BackgroundPolicy from "../../background/BackgroundPolicy.ts";
import {
  type FxAdapterV2DriverEnv,
  makeFxAdapterV2Driver,
} from "../../orchestration-v2/Adapters/FxAdapterV2.ts";
import { expandHomePathWith } from "../../pathExpansion.ts";
import { makeUnsupportedTextGeneration } from "../../textGeneration/UnsupportedTextGeneration.ts";
import { FX_DRIVER_KIND as DRIVER_KIND } from "../acp/FxAcpSupport.ts";
import { ProviderDriverError } from "../Errors.ts";
import {
  buildInitialFxProviderSnapshot,
  checkFxProviderStatus,
  fxDefaultModelId,
} from "../FxProvider.ts";
import { makeManagedServerProvider } from "../makeManagedServerProvider.ts";
import {
  defaultProviderContinuationIdentity,
  type ProviderDriver,
  type ProviderInstance,
} from "../ProviderDriver.ts";
import { mergeProviderInstanceEnvironment } from "../ProviderInstanceEnvironment.ts";
import { enrichProviderSnapshotWithVersionAdvisory } from "../providerMaintenance.modern.ts";
import * as ServerSettings from "../../serverSettings.ts";
import {
  makeVersionAdvisorySettings,
  type ProviderSnapshotSettings,
} from "../providerUpdateSettings.ts";
import { makeFxMaintenance } from "./FxMaintenance.ts";
import { discoverFxSkills } from "./FxSkills.ts";
import { withInstanceIdentity } from "./instanceIdentity.ts";

const decodeFxSettings = Schema.decodeSync(FxSettings);

export type FxDriverEnv =
  | FxAdapterV2DriverEnv
  | BackgroundPolicy.BackgroundPolicy
  | ChildProcessSpawner.ChildProcessSpawner
  | Crypto.Crypto
  | FileSystem.FileSystem
  | HttpClient.HttpClient
  | Path.Path
  | ServerSettings.ServerSettingsService;

export const FxDriver: ProviderDriver<FxSettings, FxDriverEnv> = {
  driverKind: DRIVER_KIND,
  metadata: {
    displayName: "Fx",
    supportsMultipleInstances: true,
  },
  configSchema: FxSettings,
  defaultConfig: (): FxSettings => decodeFxSettings({}),
  create: ({ instanceId, displayName, accentColor, environment, enabled, config }) =>
    Effect.gen(function* () {
      const crypto = yield* Crypto.Crypto;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const httpClient = yield* HttpClient.HttpClient;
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
        driverKind: DRIVER_KIND,
        displayName,
        accentColor,
        continuationGroupKey: continuationIdentity.continuationKey,
      });
      const effectiveConfig = {
        ...config,
        enabled,
        binaryPath: expandHomePathWith(config.binaryPath.trim(), path),
      } satisfies FxSettings;
      const snapshotSettings = yield* makeVersionAdvisorySettings(effectiveConfig);
      const resolveMaintenance = yield* makeFxMaintenance({
        binaryPath: effectiveConfig.binaryPath,
        env: processEnv,
        checksEnabled: snapshotSettings.getSettings.pipe(
          Effect.map((settings) => enabled && settings.enableProviderUpdateChecks),
        ),
      });

      const checkProvider = checkFxProviderStatus(effectiveConfig, processEnv).pipe(
        Effect.map(stampIdentity),
        Effect.provideService(Crypto.Crypto, crypto),
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      );
      const snapshot = yield* makeManagedServerProvider<ProviderSnapshotSettings<FxSettings>>({
        resolveMaintenance,
        ...snapshotSettings,
        initialSnapshot: (settings) =>
          buildInitialFxProviderSnapshot(settings.provider).pipe(Effect.map(stampIdentity)),
        checkProvider,
        enrichSnapshot: ({ settings, snapshot: current, publishSnapshot }) =>
          Effect.gen(function* () {
            const capabilities =
              settings.enableProviderUpdateChecks &&
              current.enabled &&
              current.installed &&
              current.version
                ? yield* resolveMaintenance({ checkLatest: true })
                : undefined;
            const enriched = yield* enrichProviderSnapshotWithVersionAdvisory(
              current,
              capabilities,
              settings,
            ).pipe(Effect.provideService(HttpClient.HttpClient, httpClient));
            yield* publishSnapshot(enriched);
          }),
      }).pipe(
        Effect.mapError(
          (cause) =>
            new ProviderDriverError({
              driver: DRIVER_KIND,
              instanceId,
              detail: "Failed to build Fx snapshot.",
              cause,
            }),
        ),
      );

      // "Default" selects the model the snapshot read from `fx status`.
      const orchestrationAdapter = yield* makeFxAdapterV2Driver(
        snapshot.getSnapshot.pipe(Effect.map((current) => fxDefaultModelId(current.models))),
      )
        .create({
          instanceId,
          displayName,
          accentColor,
          environment,
          enabled,
          config: effectiveConfig,
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new ProviderDriverError({
                driver: DRIVER_KIND,
                instanceId,
                detail: "Failed to build Fx orchestration adapter.",
                cause,
              }),
          ),
        );

      return {
        instanceId,
        driverKind: DRIVER_KIND,
        continuationIdentity,
        displayName,
        accentColor,
        enabled,
        snapshot,
        snapshotForCwd: (cwd: string) =>
          !effectiveConfig.enabled
            ? snapshot.getSnapshot
            : Effect.all([
                snapshot.getSnapshot,
                discoverFxSkills({ cwd, environment: processEnv }).pipe(
                  Effect.provideService(FileSystem.FileSystem, fileSystem),
                  Effect.provideService(Path.Path, path),
                ),
              ]).pipe(Effect.map(([machineSnapshot, skills]) => ({ ...machineSnapshot, skills }))),
        orchestrationAdapter,
        textGeneration: makeUnsupportedTextGeneration("Fx"),
      } satisfies ProviderInstance;
    }),
};

import type { ServerSettings, ServerSettingsError } from "@tabs/contracts";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Stream from "effect/Stream";

import { ServerSettingsService } from "../serverSettings.ts";

export interface ProviderSnapshotSettings<Settings> {
  readonly provider: Settings;
  readonly enableProviderUpdateChecks: boolean;
}

function makeProviderSnapshotSettings<Settings>(
  provider: Settings,
  settings: ServerSettings,
): ProviderSnapshotSettings<Settings> {
  return {
    provider,
    enableProviderUpdateChecks: settings.enableProviderUpdateChecks,
  };
}

export function haveProviderSnapshotSettingsChanged<Settings>(
  previous: ProviderSnapshotSettings<Settings>,
  next: ProviderSnapshotSettings<Settings>,
): boolean {
  return !Equal.equals(previous, next);
}

export function makeProviderSnapshotSettingsSource<Settings>(
  provider: Settings,
  serverSettings: Pick<ServerSettingsService["Service"], "getSettings" | "streamChanges">,
): {
  readonly getSettings: Effect.Effect<ProviderSnapshotSettings<Settings>, ServerSettingsError>;
  readonly streamSettings: Stream.Stream<ProviderSnapshotSettings<Settings>>;
} {
  const mapSettings = (settings: ServerSettings) =>
    makeProviderSnapshotSettings(provider, settings);
  return {
    getSettings: serverSettings.getSettings.pipe(Effect.map(mapSettings)),
    streamSettings: serverSettings.streamChanges.pipe(Stream.map(mapSettings)),
  };
}

// Version advisory wiring adapted from T3 Code, Copyright (c) 2026 T3 Tools Inc. (MIT).
// Instance config changes rebuild the driver. A server preference change only needs
// to replace the advisory, without starting another CLI or probing a model catalog.
export const makeVersionAdvisorySettings = Effect.fn("makeVersionAdvisorySettings")(function* <
  Settings,
>(provider: Settings) {
  const settings = yield* ServerSettingsService;
  const source = makeProviderSnapshotSettingsSource(provider, {
    getSettings: settings.getSettings,
    // Subscribe before the first read so a change during initialization is queued.
    streamChanges: yield* settings.subscribeChanges,
  });
  return {
    ...source,
    getSettings: source.getSettings.pipe(
      Effect.orElseSucceed(() => ({ provider, enableProviderUpdateChecks: false })),
    ),
    haveSettingsChanged: haveProviderSnapshotSettingsChanged<Settings>,
    checkProviderOnSettingsChange: () => false,
    awaitEnrichmentOnRefresh: true,
  };
});

// Adapted from the T3 Code managed drivers. Copyright (c) 2026 T3 Tools Inc. MIT license.
import type { ProviderInstallState, ServerProvider } from "@tabs/contracts";
import { compareSemverVersions } from "@tabs/shared/semver";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import {
  createProviderVersionAdvisory,
  type ProviderMaintenanceCapabilities,
  type ProviderMaintenanceManagedAction,
} from "./providerMaintenance.ts";

interface ManagedInstallation {
  readonly managedDirectory: string;
  readonly state: Effect.Effect<ProviderInstallState>;
  readonly changes: Stream.Stream<ProviderInstallState>;
  readonly startUpdate: (
    expectedVersion: string,
  ) => Effect.Effect<ProviderInstallState, { readonly detail: string }>;
}

// Google's paired runtime uses a prefix. Date tags and prereleases have no stable comparison.
export function stableManagedVersion(driver: string, value: string | null): string | null {
  if (!value) return null;
  const version =
    driver === "antigravity"
      ? value.replace(/^(?:agy_acp_server_|v)/u, "")
      : value.replace(/^v/u, "");
  return /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/u.test(version) &&
    version.split(".").every((part) => Number.isSafeInteger(Number(part)))
    ? version
    : null;
}

const running = ({ phase }: ProviderInstallState) =>
  phase === "downloading" || phase === "extracting" || phase === "verifying";

export function managedRuntimeCapabilities(
  installation: ManagedInstallation,
  state: ProviderInstallState,
): ProviderMaintenanceCapabilities {
  const { driver, version } = state;
  const manual = { provider: driver, packageName: null, update: null };
  const installedVersion = stableManagedVersion(driver, state.installedVersion);
  const latestVersion = stableManagedVersion(driver, version);
  if (
    (driver !== "codex" && driver !== "antigravity") ||
    state.source !== "managed" ||
    !installation.managedDirectory.trim() ||
    installedVersion === null ||
    (version !== null && latestVersion === null)
  )
    return manual;

  // The executable lives in a versioned directory. Keep the same owner across activations.
  const managed: ProviderMaintenanceCapabilities = {
    ...manual,
    commandPath: installation.managedDirectory,
    managedRuntime: true,
    latestVersion,
  };
  if (
    running(state) ||
    version === null ||
    latestVersion === null ||
    compareSemverVersions(latestVersion, installedVersion) <= 0
  )
    return managed;

  const run: ProviderMaintenanceManagedAction["run"] = Effect.fn("managedRuntime.update")(
    function* (expectedVersion, onProgress) {
      const changed = () =>
        Effect.fail(
          new Error("The managed installation changed. Check for updates and try again."),
        );
      const current = yield* installation.state;
      if (
        expectedVersion !== latestVersion ||
        current.driver !== driver ||
        current.source !== "managed" ||
        current.operationId !== state.operationId ||
        current.installedVersion !== state.installedVersion ||
        current.executablePath !== state.executablePath ||
        current.version !== version ||
        running(current)
      )
        return yield* changed();

      // Pass the original release tag back to the installer, which checks its current manifest.
      const started = yield* installation
        .startUpdate(version)
        .pipe(Effect.mapError((error) => new Error(error.detail)));
      const id = started.operationId;
      if (!id?.trim() || id === current.operationId) return yield* changed();
      const belongs = (next: ProviderInstallState) =>
        next.driver === driver &&
        next.operationId === id &&
        next.source === "managed" &&
        (!running(next) ||
          (next.version === version && next.installedVersion === state.installedVersion));
      const reported = new Set<ProviderInstallState["phase"]>();
      const progress = (next: ProviderInstallState) => {
        if (!running(next) || !next.message || reported.has(next.phase)) return Effect.void;
        reported.add(next.phase);
        return onProgress(next.message);
      };
      if (!belongs(started)) return yield* changed();
      yield* progress(started);
      const finished = running(started)
        ? yield* installation.changes.pipe(
            Stream.takeUntil((next) => !belongs(next) || !running(next)),
            Stream.tap((next) => (belongs(next) ? progress(next) : Effect.void)),
            Stream.runLast,
            Effect.map(Option.getOrElse(() => started)),
          )
        : started;
      if (!belongs(finished)) return yield* changed();
      if (finished.phase === "cancelled" || finished.phase === "failed") {
        return yield* Effect.fail(
          new Error(finished.message ?? "The managed update did not finish."),
        );
      }
      // A successful activation may immediately publish the next offer in version.
      if (finished.phase !== "succeeded" || finished.installedVersion !== version)
        return yield* changed();
      const active = yield* installation.state;
      if (!belongs(active) || active.phase !== "succeeded" || active.installedVersion !== version)
        return yield* changed();
    },
  );
  return { ...managed, managedUpdate: { lockKey: `${driver}-managed`, installedVersion, run } };
}

export function withManagedAdvisory(
  snapshot: ServerProvider,
  capabilities: ProviderMaintenanceCapabilities,
): ServerProvider {
  const currentVersion = stableManagedVersion(snapshot.driver, snapshot.version);
  if (
    !capabilities.managedRuntime ||
    snapshot.driver !== capabilities.provider ||
    !snapshot.enabled ||
    !snapshot.installed ||
    !currentVersion ||
    (capabilities.managedUpdate && capabilities.managedUpdate.installedVersion !== currentVersion)
  )
    return snapshot;
  return {
    ...snapshot,
    versionAdvisory: createProviderVersionAdvisory({
      driver: snapshot.driver,
      currentVersion,
      latestVersion: capabilities.latestVersion ?? null,
      checkedAt: snapshot.checkedAt,
      maintenanceCapabilities: capabilities,
    }),
  };
}

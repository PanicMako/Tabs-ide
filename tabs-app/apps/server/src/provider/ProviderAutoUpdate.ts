// Adapted from T3 Code. Copyright (c) 2026 T3 Tools Inc. MIT license.
import type { ServerProvider } from "@tabs/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import * as KeepAwake from "../background/KeepAwake.ts";
import { forkParked } from "../serverActivation.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { ProviderInstanceRegistry } from "./ProviderInstanceRegistry.ts";
import { ProviderInstallationGate, launchedInstallation } from "./ProviderInstallationGate.ts";
import { ProviderRegistry } from "./ProviderRegistry.ts";
import { installationTargetKey } from "./providerInstallationIdentity.ts";
import { makeTargetedProviderUpdateAction } from "./providerMaintenance.modern.ts";
import { machineHasWork, workLease } from "./providerMaintenanceCommandCoordinator.ts";
import { stableManagedVersion } from "./managedProviderMaintenance.ts";
import { ProviderMaintenanceRunner } from "./providerMaintenanceRunner.ts";

const DAY = 86_400_000;
export type SeenReleases = Map<string, { version: string; due: number; attempts: number }>;

export const sweep = Effect.fn("ProviderAutoUpdate.sweep")(function* (
  idleAndEnabled: Effect.Effect<boolean>,
  seen: SeenReleases,
) {
  if (!(yield* idleAndEnabled)) return;
  const registry = yield* ProviderRegistry;
  const runner = yield* ProviderMaintenanceRunner;
  const now = yield* Clock.currentTimeMillis;
  const releases = new Map<string, { account: ServerProvider; version: string }>();
  const blocked = new Set<string>();
  const owners = new Map<string, string | null>();
  const accounts = (yield* registry.refresh()).filter((p) => p.enabled && p.installed);
  const drivers = new Set(
    accounts
      .filter(
        (p) =>
          p.version && p.versionAdvisory?.canUpdate && p.versionAdvisory.status === "behind_latest",
      )
      .map((p) => p.driver),
  );
  for (const account of accounts) {
    if (!drivers.has(account.driver)) continue;
    const advisory = account.versionAdvisory;
    const capabilities = yield* registry.getProviderMaintenanceCapabilitiesForInstance(
      account.instanceId,
      account.driver,
    );
    // Resolve siblings even when their version probe failed. Losing ownership
    // or finding two installers for one executable invalidates the whole wait.
    const id = capabilities.commandPath ? installationTargetKey(capabilities) : null;
    if (advisory?.installationId && advisory.installationId !== id) {
      blocked.add(advisory.installationId);
      if (id) blocked.add(id);
    }
    if (capabilities.commandPath) {
      const path = JSON.stringify([account.driver, capabilities.commandPath]);
      const owner = owners.get(path);
      if (owner === undefined) owners.set(path, id);
      else if (owner !== id) {
        if (owner) blocked.add(owner);
        if (id) blocked.add(id);
      }
    }
    if (!id || blocked.has(id)) continue;
    const version = advisory?.latestVersion?.replace(/^v/, "");
    const previous = releases.get(id);
    const compatibility = account.compatibilityAdvisory?.latestVersionStatus;
    const managed =
      capabilities.managedRuntime &&
      capabilities.managedUpdate &&
      capabilities.latestVersion === version &&
      capabilities.managedUpdate.installedVersion ===
        stableManagedVersion(account.driver, account.version);
    // No global "latest" installs. Only the precise verified release that completed
    // the waiting period is eligible, and all accounts sharing it must agree.
    if (
      !account.version ||
      !advisory?.canUpdate ||
      !version ||
      advisory.status !== "behind_latest" ||
      capabilities.provider !== account.driver ||
      (!managed && !makeTargetedProviderUpdateAction(capabilities, version)) ||
      compatibility === "broken" ||
      compatibility === "unsupported" ||
      (previous && previous.version !== version) ||
      account.updateState?.status === "running" ||
      account.updateState?.status === "queued"
    ) {
      blocked.add(id);
      continue;
    }
    releases.set(id, { account, version });
  }
  for (const id of seen.keys()) if (blocked.has(id) || !releases.has(id)) seen.delete(id);
  for (const [id, { account, version }] of releases) {
    if (blocked.has(id)) continue;
    const entry = seen.get(id);
    if (entry?.version !== version) {
      seen.set(id, { version, due: now + DAY, attempts: 0 });
      continue;
    }
    if (now < entry.due || entry.attempts >= 2) continue;
    if (!(yield* idleAndEnabled)) return;
    const result = yield* runner
      .updateProvider({
        provider: account.driver,
        instanceId: account.instanceId,
        automatic: { installationId: id, version, canStart: idleAndEnabled },
      })
      .pipe(Effect.orElseSucceed(() => null));
    const after = result?.providers.find((p) => p.instanceId === account.instanceId)?.updateState;
    // A busy, abandoned or superseded request costs no retry.
    if (!after?.finishedAt || after.finishedAt === account.updateState?.finishedAt) continue;
    entry.attempts = after.status === "succeeded" ? 2 : entry.attempts + 1;
    entry.due = (yield* Clock.currentTimeMillis) + DAY;
  }
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const settings = yield* ServerSettingsService;
    const sql = yield* SqlClient.SqlClient;
    const instances = yield* ProviderInstanceRegistry;
    const gate = yield* ProviderInstallationGate;
    yield* gate.setInstallationResolver((id) =>
      instances
        .getInstance(id)
        .pipe(
          Effect.flatMap((instance) =>
            instance
              ? instance.snapshot.resolveMaintenance().pipe(Effect.map(launchedInstallation))
              : Effect.succeed(null),
          ),
        ),
    );
    // Other Tabs servers on this machine may use the same executable, even
    // when their own automatic update switches are off.
    yield* KeepAwake.holdWhileWanted(
      yield* KeepAwake.activeWork(KeepAwake.hasProviderWork),
      Effect.scoped(Effect.flatMap(workLease(), (lease) => lease.lost)).pipe(
        Effect.catchCause(() =>
          Effect.logWarning("Could not publish active provider work.").pipe(
            Effect.andThen(Effect.sleep("1 minute")),
          ),
        ),
        Effect.forever,
      ),
    ).pipe(forkParked);
    const seen: SeenReleases = new Map();
    const eligible = Effect.gen(function* () {
      const current = yield* settings.getSettings;
      if (!current.autoUpdateProviders || !current.enableProviderUpdateChecks) {
        seen.clear();
        return false;
      }
      return !(yield* KeepAwake.hasProviderWork) && !(yield* machineHasWork());
    }).pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.orElseSucceed(() => false),
    );
    yield* Effect.sleep("5 minutes").pipe(
      Effect.andThen(
        sweep(eligible, seen).pipe(
          Effect.catchCause(() => Effect.logWarning("Provider update check did not finish.")),
          Effect.andThen(Effect.sleep("30 minutes")),
          Effect.forever,
        ),
      ),
      forkParked,
    );
  }),
);

import {
  defaultInstanceIdForDriver,
  ProviderDriverKind,
  ServerProviderUpdateError,
  type ProviderInstanceId,
  type ServerProvider,
  type ServerProviderUpdatedPayload,
  type ServerProviderUpdateInput,
  type ServerProviderUpdateState,
  type ServerSettings,
} from "@tabs/contracts";
import * as ProviderInstallationGate from "./ProviderInstallationGate.ts";
import { HostProcessEnvironment } from "@tabs/shared/hostProcess";
import { CommandResolutionCache, resolveSpawnCommand } from "@tabs/shared/shell";
import { compareSemverVersions } from "@tabs/shared/semver";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { HttpClient } from "effect/unstable/http";
import { ChildProcess, ChildProcessSpawner } from "effect/unstable/process";

import { stripVTControlCharacters } from "node:util";
import { redactSupportBundleText } from "../diagnostics/SupportBundle.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { providerAccountVersions } from "./ProviderAccountEdit.ts";
import { stableManagedVersion } from "./managedProviderMaintenance.ts";
import { canCheckProviderVersion, ProviderRegistry } from "./ProviderRegistry.ts";
import { makeProviderMaintenanceCommandCoordinator } from "./providerMaintenanceCommandCoordinator.ts";
import {
  createProviderVersionAdvisory,
  enrichProviderSnapshotWithVersionAdvisory,
  resolveLatestProviderVersion,
} from "./providerMaintenance.ts";
import { makeTargetedProviderUpdateAction } from "./providerMaintenance.modern.ts";
import {
  providerUpdateEnvironment,
  installationTargetKey,
  sameActivatedInstallation,
} from "./providerInstallationIdentity.ts";
import { resolveProviderCompatibility } from "./providerCompatibility.ts";
import { BUNDLED_MODEL_MANIFEST, ModelManifest } from "./ModelManifest.ts";
import { ProviderInstanceRegistry } from "./ProviderInstanceRegistry.ts";
import type { ProviderMaintenanceCapabilities } from "./providerMaintenance.ts";
import { collectUint8StreamText } from "../stream/collectUint8StreamText.ts";
import { AntigravityInstallation } from "./AntigravityInstallation.ts";
import { CodexInstallation } from "./CodexInstallation.ts";
import { ManagedPolicy } from "../policy/ManagedPolicy.ts";
import { disallowedDriverReason } from "../policy/managedProviders.ts";

const isServerProviderUpdateError = Schema.is(ServerProviderUpdateError);

const UPDATE_TIMEOUT_MS = 5 * 60_000;
const UPDATE_OUTPUT_MAX_BYTES = 10_000;

interface ProviderInstallCommand {
  readonly executable: string;
  readonly args: ReadonlyArray<string>;
  readonly lockKey: string;
}

/**
 * Server-owned install commands keyed by driver kind slug. The web never
 * supplies a shell string (RCE guard) — install is resolved here so the only
 * thing a client names is the configured instance + the action.
 */
const PROVIDER_INSTALL_COMMANDS: Readonly<Record<string, ProviderInstallCommand>> = {
  codex: { executable: "npm", args: ["install", "-g", "@openai/codex"], lockKey: "npm-global" },
  claudeAgent: {
    executable: "npm",
    args: ["install", "-g", "@anthropic-ai/claude-code"],
    lockKey: "npm-global",
  },
  cursor: {
    executable: "sh",
    args: ["-c", "curl https://cursor.com/install -fsS | bash"],
    lockKey: "cursor-install",
  },
  grok: {
    executable: "npm",
    args: ["install", "-g", "@xai-official/grok"],
    lockKey: "npm-global",
  },
  opencode: { executable: "npm", args: ["install", "-g", "opencode-ai"], lockKey: "npm-global" },
  kilo: { executable: "npm", args: ["install", "-g", "@kilocode/cli"], lockKey: "npm-global" },
  // Factory distributes Droid via its own installer. The unscoped npm name is unrelated.
  copilot: { executable: "npm", args: ["install", "-g", "@github/copilot"], lockKey: "npm-global" },
};

function resolveInstallCommand(provider: ProviderDriverKind): ProviderInstallCommand | null {
  return PROVIDER_INSTALL_COMMANDS[provider as unknown as string] ?? null;
}

export interface ProviderMaintenanceCommandResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  readonly stdoutTruncated: boolean;
  readonly stderrTruncated: boolean;
}

export type ProviderMaintenanceTarget =
  | ProviderDriverKind
  | {
      readonly provider: ProviderDriverKind;
      readonly instanceId?: ProviderInstanceId | undefined;
      readonly targetVersion?: string | undefined;
      readonly expected?: ServerProviderUpdateInput["expected"];
      /** Internal only. No client can supply a command, a release pin, or an eligibility callback. */
      readonly automatic?: {
        readonly installationId: string;
        readonly version: string;
        readonly canStart: Effect.Effect<boolean>;
      };
    };

export interface ProviderMaintenanceRunnerShape {
  readonly checkForUpdates: (
    instanceId?: ProviderInstanceId,
  ) => Effect.Effect<ServerProviderUpdatedPayload>;
  readonly updateProvider: (
    target: ProviderMaintenanceTarget,
  ) => Effect.Effect<ServerProviderUpdatedPayload, ServerProviderUpdateError>;
  /**
   * Install a provider's CLI using the server-owned install command for its
   * driver kind. Progress is projected onto the same volatile `updateState`
   * channel the UI already renders, then the instance is refreshed so a
   * successful install flips the provider to `installed`.
   */
  readonly installProvider: (
    target: ProviderMaintenanceTarget,
  ) => Effect.Effect<ServerProviderUpdatedPayload, ServerProviderUpdateError>;
}

export class ProviderMaintenanceRunner extends Context.Service<
  ProviderMaintenanceRunner,
  ProviderMaintenanceRunnerShape
>()("tabs/provider/providerMaintenanceRunner") {}

class ProviderMaintenanceCommandError extends Data.TaggedError("ProviderMaintenanceCommandError")<{
  readonly message: string;
  readonly cause?: unknown;
}> {}

interface VerifiedProviderRefresh {
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly verifiedProviders: ReadonlyArray<ServerProvider>;
}

const nowIso = Effect.map(DateTime.now, DateTime.formatIso);

const runProviderMaintenanceCommandWithSpawner = Effect.fn("ProviderMaintenanceRunner.runCommand")(
  function* (input: {
    readonly spawner: ChildProcessSpawner.ChildProcessSpawner["Service"];
    readonly fs: FileSystem.FileSystem;
    readonly command: string;
    readonly args: ReadonlyArray<string>;
    readonly env?: Readonly<Record<string, string>>;
    readonly lockKey?: string;
  }) {
    const collectCommandResult = Effect.fn("ProviderMaintenanceRunner.collectCommandResult")(
      function* () {
        const host = yield* HostProcessEnvironment;
        const env = providerUpdateEnvironment(host, input.env, input.lockKey);
        if (input.lockKey === "homebrew") {
          // Adapted from T3 Code. Copyright (c) 2026 T3 Tools Inc. MIT license.
          // Let the downloader report a stall and let brew unwind its locks itself.
          env.HOMEBREW_CURLRC =
            host.HOMEBREW_CURLRC ??
            (yield* Effect.gen(function* () {
              const file = yield* input.fs.makeTempFileScoped({ prefix: "tabs-homebrew-curl-" });
              yield* input.fs.writeFileString(
                file,
                "connect-timeout = 30\nspeed-limit = 1\nspeed-time = 120\n",
              );
              return file;
            }).pipe(
              Effect.mapError(
                (cause) =>
                  new ProviderMaintenanceCommandError({
                    message: "Could not configure Homebrew download timeouts.",
                    cause,
                  }),
              ),
            ));
        }
        const resolved = yield* resolveSpawnCommand(input.command, input.args, {
          env,
          extendEnv: false,
        });
        const child = yield* input.spawner
          .spawn(
            ChildProcess.make(resolved.command, resolved.args, {
              env,
              extendEnv: false,
              stdin: "ignore",
              shell: resolved.shell,
            }),
          )
          .pipe(
            Effect.mapError(
              (cause) =>
                new ProviderMaintenanceCommandError({
                  message: `Failed to run update command ${input.command}: ${cause.message}`,
                  cause,
                }),
            ),
          );
        yield* Effect.addFinalizer(() => child.kill().pipe(Effect.ignore));

        const [stdout, stderr, exitCode] = yield* Effect.all(
          [
            collectUint8StreamText({
              stream: child.stdout,
              maxBytes: UPDATE_OUTPUT_MAX_BYTES,
            }),
            collectUint8StreamText({
              stream: child.stderr,
              maxBytes: UPDATE_OUTPUT_MAX_BYTES,
            }),
            child.exitCode,
          ],
          { concurrency: "unbounded" },
        ).pipe(
          Effect.mapError(
            (cause) =>
              new ProviderMaintenanceCommandError({
                message: cause instanceof Error ? cause.message : "Update command failed to run.",
                cause,
              }),
          ),
        );

        return {
          stdout: stdout.text,
          stderr: stderr.text,
          exitCode: Number(exitCode),
          timedOut: false,
          stdoutTruncated: stdout.truncated,
          stderrTruncated: stderr.truncated,
        } satisfies ProviderMaintenanceCommandResult;
      },
    );

    // An installer can be in the middle of replacing a binary when a client
    // disconnects. Keep the command and its locks together until it exits.
    return yield* collectCommandResult().pipe(Effect.scoped);
  },
);

function trimNullable(value: string): string | null {
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function truncateText(value: string, maxLength: number): string {
  return value.length <= maxLength ? value : value.slice(0, maxLength);
}

function commandOutput(result: ProviderMaintenanceCommandResult): string | null {
  const output = trimNullable([result.stderr, result.stdout].filter(Boolean).join("\n\n"));
  if (!output) {
    return null;
  }
  // The maintenance state also reaches connected clients with read access.
  const safe = redactSupportBundleText(stripVTControlCharacters(output))
    .replace(/\bhttps?:\/\/[^\s"'<>]+/giu, "<registry>")
    .replace(/\b(?:Bearer|Basic)\s+\S+|(?:_authToken|token)\s*=\s*\S+/giu, "<redacted>")
    .replace(/(?:[A-Za-z]:[\\/]|\/(?:Users|home|private|tmp|root|var)\/)[^\r\n"']*/gu, "<path>");
  return truncateText(safe, UPDATE_OUTPUT_MAX_BYTES);
}

function failureMessage(result: ProviderMaintenanceCommandResult): string {
  if (result.timedOut) {
    return "Update timed out.";
  }
  if (result.exitCode !== null && result.exitCode !== 0) {
    // Adapted from T3 Code. Copyright (c) 2026 T3 Tools Inc. MIT license.
    // Use npm's error code before its trailing proxy hint and debug log path.
    const code = result.stderr.match(/^npm (?:error|ERR!) code (E[A-Z0-9_]{2,30})\b/m)?.[1];
    if (code) {
      const reason = /^(?:EACCES|EPERM)$/.test(code)
        ? "The installer does not have permission to replace this tool."
        : /^(?:ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|ENOTFOUND|EAI_AGAIN)$/.test(
              code,
            )
          ? "The installer could not reach the package registry."
          : code === "E404"
            ? "The package registry could not find the requested release."
            : code === "ENOSPC"
              ? "The machine ran out of disk space."
              : "The package manager could not install the update.";
      return `${reason} (npm ${code})`;
    }
    return `Update command exited with code ${result.exitCode}.`;
  }
  return "Update command failed.";
}

function isOutdatedProvider(provider: ServerProvider | undefined): boolean {
  return provider?.versionAdvisory?.status === "behind_latest";
}

function isStillInstalled(provider: ServerProvider): boolean {
  return provider.installed;
}

/** Signed out with a readable version still counts as able to start. */
function failsToStart(provider: ServerProvider): boolean {
  return (
    provider.status === "error" && !(provider.auth.status === "unauthenticated" && provider.version)
  );
}

function makeUpdateState(input: {
  readonly status: ServerProviderUpdateState["status"];
  readonly startedAt: string | null;
  readonly finishedAt: string | null;
  readonly message: string | null;
  readonly output?: string | null;
}): ServerProviderUpdateState {
  return {
    status: input.status,
    startedAt: input.startedAt,
    finishedAt: input.finishedAt,
    message: input.message,
    output: input.output ?? null,
  };
}

export const make = Effect.fn("ProviderMaintenanceRunner.make")(function* () {
  const providerRegistry = yield* ProviderRegistry;
  const scope = yield* Effect.scope;
  const settings = yield* Effect.serviceOption(ServerSettingsService);
  const manifest = yield* Effect.serviceOption(ModelManifest);
  const instances = yield* Effect.serviceOption(ProviderInstanceRegistry);
  const gate = yield* Effect.serviceOption(ProviderInstallationGate.ProviderInstallationGate);
  const { summary: policy } = yield* ManagedPolicy;
  const antigravityInstallation = yield* Effect.serviceOption(AntigravityInstallation);
  const codexInstallation = yield* Effect.serviceOption(CodexInstallation);
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const fs = yield* FileSystem.FileSystem;
  const httpClient = yield* HttpClient.HttpClient;
  const runMaintenanceCommand = (
    command: string,
    args: ReadonlyArray<string>,
    env?: Readonly<Record<string, string>>,
    lockKey?: string,
  ) =>
    runProviderMaintenanceCommandWithSpawner({
      spawner,
      fs,
      command,
      args,
      ...(env ? { env } : {}),
      ...(lockKey ? { lockKey } : {}),
    });
  const commandCoordinator = yield* makeProviderMaintenanceCommandCoordinator({
    makeLockError: (_, reason) =>
      new ServerProviderUpdateError({
        provider: ProviderDriverKind.make("unknown"),
        reason:
          reason === "busy"
            ? "Another provider update is still running. Try again in a moment."
            : "Tabs could not secure the installation. Check permissions and try again.",
      }),
    makeAlreadyRunningError: () =>
      new ServerProviderUpdateError({
        provider: "unknown" as ProviderDriverKind,
        reason: "An update is already running for this provider.",
      }),
  });

  const verifyRefreshedProvider = (
    provider: ProviderDriverKind,
    maintenanceCapabilities: ProviderMaintenanceCapabilities,
    instanceId: ProviderInstanceId,
  ): Effect.Effect<VerifiedProviderRefresh> =>
    providerRegistry.getProviders.pipe(
      Effect.map((providers) => {
        const instanceIds: Array<ProviderInstanceId> = [];
        for (const candidate of providers) {
          if (candidate.driver === provider && candidate.instanceId === instanceId) {
            instanceIds.push(candidate.instanceId);
          }
        }
        return instanceIds;
      }),
      Effect.flatMap((instanceIds) =>
        instanceIds.length === 0
          ? providerRegistry.refreshInstance(instanceId)
          : Effect.forEach(
              instanceIds,
              (instanceId) => providerRegistry.refreshInstance(instanceId),
              {
                concurrency: "unbounded",
                discard: true,
              },
            ).pipe(Effect.andThen(providerRegistry.getProviders)),
      ),
      Effect.flatMap((providers) => {
        const refreshedProviders = providers.filter(
          (candidate) => candidate.driver === provider && candidate.instanceId === instanceId,
        );
        if (refreshedProviders.length === 0) {
          return Effect.succeed<VerifiedProviderRefresh>({
            providers,
            verifiedProviders: [],
          });
        }
        return Effect.forEach(
          refreshedProviders,
          (refreshedProvider) =>
            enrichProviderSnapshotWithVersionAdvisory(
              refreshedProvider,
              maintenanceCapabilities,
            ).pipe(Effect.provideService(HttpClient.HttpClient, httpClient)),
          {
            concurrency: "unbounded",
          },
        ).pipe(
          Effect.map(
            (verifiedProviders): VerifiedProviderRefresh => ({
              providers,
              verifiedProviders,
            }),
          ),
          Effect.catchCause((cause) =>
            Effect.logWarning("Provider post-update version verification failed", {
              provider,
              cause: Cause.pretty(cause),
            }).pipe(
              Effect.as<VerifiedProviderRefresh>({
                providers,
                verifiedProviders: refreshedProviders,
              }),
            ),
          ),
        );
      }),
    );

  // An explicit check bypasses the ordinary installer release cache. A full
  // refresh would also start model discovery and potentially read quota.
  const checkForUpdates: ProviderMaintenanceRunnerShape["checkForUpdates"] = Effect.fn(
    "ProviderMaintenanceRunner.checkForUpdates",
  )(function* (only) {
    const providers = yield* providerRegistry.getProviders;
    const publish = providerRegistry.publishVersionAdvisory;
    if (!publish || Option.isNone(settings) || Option.isNone(instances)) return { providers };
    const registry = instances.value;
    const readSettings = settings.value.getSettings.pipe(Effect.orElseSucceed(() => null));
    const initial = yield* readSettings;
    if (!initial?.enableProviderUpdateChecks) return { providers };

    // Several accounts can use one private runtime. Let its installer own
    // upstream throttling and wait for the same check within this request.
    const codex = yield* Effect.cached(
      Option.isSome(codexInstallation) ? codexInstallation.value.checkForUpdate : Effect.void,
    );
    const antigravity = yield* Effect.cached(
      Option.isSome(antigravityInstallation)
        ? antigravityInstallation.value.checkForUpdate
        : Effect.void,
    );

    const check = Effect.fn("ProviderMaintenanceRunner.checkInstance")(function* (
      checked: ServerProvider,
    ) {
      const { instanceId, driver } = checked;
      const instance = yield* registry.getInstance(instanceId);
      if (!instance?.enabled || instance.driverKind !== driver) return;
      const account = (value: ServerSettings) =>
        value.providerInstances[instanceId] ??
        value.providers[driver as keyof ServerSettings["providers"]];
      const isCurrent = Effect.gen(function* () {
        const current = yield* readSettings;
        if (
          !current?.enableProviderUpdateChecks ||
          !Equal.equals(account(current), account(initial)) ||
          (yield* registry.getInstance(instanceId)) !== instance ||
          (registry.policyDenial && (yield* registry.policyDenial(instanceId)))
        )
          return false;
        const snapshot = (yield* providerRegistry.getProviders).find(
          (p) => p.instanceId === instanceId,
        );
        return (
          !!snapshot &&
          canCheckProviderVersion(snapshot) &&
          snapshot.driver === driver &&
          snapshot.version === checked.version &&
          snapshot.versionAdvisory === checked.versionAdvisory
        );
      });
      if (!(yield* isCurrent)) return;

      const resolve = () =>
        providerRegistry.getProviderMaintenanceCapabilitiesForInstance(instanceId, driver, {
          fresh: true,
        });
      const prior = checked.versionAdvisory?.installationId;
      const lookup = Effect.gen(function* () {
        const original = yield* resolve();
        if (original.provider !== driver || !(yield* isCurrent)) return;
        const owner = installationTargetKey(original);
        // A replacement executable needs a new health probe to prove its
        // installed version. Never pair its release with the old binary.
        if (prior && prior !== owner) return null;
        let capabilities = original;
        let latestVersion: string | null;
        if (original.managedRuntime) {
          if (driver !== "codex" && driver !== "antigravity") return null;
          yield* driver === "codex" ? codex : antigravity;
          if (!(yield* isCurrent)) return;
          capabilities = yield* resolve();
          latestVersion = capabilities.latestVersion ?? null;
        } else {
          if (
            !original.lookupLatestVersion &&
            original.latestVersion === undefined &&
            !original.packageName &&
            !original.update &&
            !checked.versionAdvisory?.latestVersion
          )
            return;
          latestVersion = yield* resolveLatestProviderVersion(original, { fresh: true }).pipe(
            Effect.provideService(HttpClient.HttpClient, httpClient),
          );
          // A deferred release lookup can outlive a symlink or package manager
          // change. Native drivers that return a version inline already checked
          // their channel.
          if (
            original.lookupLatestVersion ||
            (original.latestVersion === undefined &&
              !original.requireVerifiedLatestVersion &&
              (original.packageName || original.update?.executable === "brew"))
          ) {
            if (!(yield* isCurrent)) return;
            capabilities = yield* resolve();
          }
        }
        if (
          capabilities.provider !== driver ||
          installationTargetKey(capabilities) !== owner ||
          capabilities.commandPath !== original.commandPath ||
          capabilities.packageName !== original.packageName ||
          capabilities.releaseChannel !== original.releaseChannel ||
          capabilities.requireVerifiedLatestVersion !== original.requireVerifiedLatestVersion
        )
          return null;
        const currentVersion = capabilities.managedRuntime
          ? stableManagedVersion(driver, checked.version)
          : checked.version;
        if (
          !currentVersion ||
          (capabilities.managedUpdate &&
            capabilities.managedUpdate.installedVersion !== currentVersion)
        )
          return null;
        return createProviderVersionAdvisory({
          driver,
          currentVersion,
          latestVersion,
          checkedAt: yield* nowIso,
          maintenanceCapabilities: capabilities,
        });
      });
      const result = yield* lookup.pipe(
        Effect.timeoutOrElse({ duration: "25 seconds", orElse: () => Effect.succeed(null) }),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning("Could not check a provider release", { driver }).pipe(
                Effect.as(null),
              ),
        ),
      );
      if (result === undefined || !(yield* isCurrent)) return;
      // A timeout is not a successful recheck of a stale offer. Keep the old
      // installation identity until a health probe observes its replacement.
      const advisory = result ?? {
        ...createProviderVersionAdvisory({
          driver,
          currentVersion: checked.version,
          checkedAt: yield* nowIso,
        }),
        ...(prior ? { installationId: prior } : {}),
      };
      yield* publish({ instance, checked, advisory });
    });

    yield* Effect.forEach(
      providers.filter(
        (p) =>
          (only === undefined || only === p.instanceId) &&
          canCheckProviderVersion(p) &&
          disallowedDriverReason(policy, p.driver) === undefined,
      ),
      check,
      { concurrency: 4, discard: true },
    );
    return { providers: yield* providerRegistry.getProviders };
  });

  const updateProvider: ProviderMaintenanceRunnerShape["updateProvider"] = Effect.fn(
    "ProviderMaintenanceRunner.updateProvider",
  )(function* (target) {
    const provider = typeof target === "string" ? target : target.provider;
    const instanceId =
      typeof target === "string"
        ? defaultInstanceIdForDriver(provider)
        : (target.instanceId ?? defaultInstanceIdForDriver(provider));
    const reason = disallowedDriverReason(policy, provider);
    if (reason !== undefined) return yield* new ServerProviderUpdateError({ provider, reason });
    const automatic = typeof target === "string" ? undefined : target.automatic;
    const requested = typeof target === "string" ? undefined : target.targetVersion;
    const expected = typeof target === "string" ? undefined : target.expected;
    // A single-account review from an older desktop is valid only while
    // this installation still belongs to that account alone.
    const reviewedVersions = expected
      ? (expected.accountVersions ?? { [instanceId]: expected.accountVersion })
      : undefined;
    const reviewIsCurrent = Effect.gen(function* () {
      if (!expected && !automatic && !initial.requireVerifiedLatestVersion) return true;
      if (Option.isNone(settings)) return !expected;
      const current = yield* settings.value.getSettings.pipe(Effect.orElseSucceed(() => null));
      if (!current?.enableProviderUpdateChecks) return false;
      if (!expected || !reviewedVersions) return true;
      const versions: Readonly<Record<string, string>> = providerAccountVersions(current);
      return (
        reviewedVersions[instanceId] === expected.accountVersion &&
        Object.entries(reviewedVersions).every(
          ([id, revision]) => Object.hasOwn(versions, id) && versions[id] === revision,
        )
      );
    });
    const reviewMatches = (account: ServerProvider) => {
      if (!expected) return true;
      const advisory = account.versionAdvisory;
      return (
        advisory?.canUpdate &&
        advisory.status === "behind_latest" &&
        advisory.installationId === expected.installationId &&
        advisory.latestVersion === expected.latestVersion
      );
    };
    const initial = yield* providerRegistry.getProviderMaintenanceCapabilitiesForInstance(
      instanceId,
      provider,
    );
    const targetKey = installationTargetKey(initial);
    const lockKey = initial.update?.lockKey ?? initial.managedUpdate?.lockKey;
    if (initial.provider !== provider || !lockKey || !targetKey) {
      return yield* new ServerProviderUpdateError({
        provider,
        reason: "This provider does not support one-click updates.",
      });
    }
    const snapshots = yield* providerRegistry.getProviders;
    const previous = snapshots.find((p) => p.instanceId === instanceId && p.driver === provider);
    if (!previous || !previous.enabled || !previous.installed) {
      return yield* new ServerProviderUpdateError({
        provider,
        reason: "Enable and install this provider before updating it.",
      });
    }
    if (
      expected &&
      (typeof target === "string" ||
        !target.instanceId ||
        requested !== undefined ||
        expected.installationId !== targetKey ||
        !reviewMatches(previous) ||
        !(yield* reviewIsCurrent))
    ) {
      return yield* new ServerProviderUpdateError({
        provider,
        reason: "The provider account, installation or release changed. Review updates again.",
      });
    }
    if (automatic && automatic.installationId !== targetKey) return { providers: snapshots };
    // Different subscriptions and auth homes may run the very same executable.
    const sharingInstallation = (accounts: readonly ServerProvider[], fresh = false) =>
      Effect.gen(function* () {
        const candidates = yield* Effect.forEach(
          accounts.filter((p) => p.driver === provider),
          (account) =>
            Effect.gen(function* () {
              const other =
                account.instanceId === instanceId
                  ? initial
                  : yield* providerRegistry.getProviderMaintenanceCapabilitiesForInstance(
                      account.instanceId,
                      provider,
                      { fresh },
                    );
              const sameOwner = installationTargetKey(other) === targetKey;
              const samePath = !!initial.commandPath && initial.commandPath === other.commandPath;
              return { account, sameOwner, samePath };
            }),
          { concurrency: 4 },
        );
        return {
          sharing: candidates.filter((c) => c.sameOwner || c.samePath).map((c) => c.account),
          conflict: candidates.some(
            (c) => c.account.enabled && c.account.installed && c.samePath && !c.sameOwner,
          ),
        };
      });
    const { sharing, conflict } = yield* sharingInstallation(snapshots);
    const recipients = sharing.filter((p) => p.enabled);
    const affected = recipients.filter((p) => p.installed);
    const matchesGroup = (accounts: readonly ServerProvider[]) => {
      const ids = new Set(accounts.map((p) => p.instanceId));
      if (ids.size !== accounts.length || !ids.has(instanceId)) return false;
      if (reviewedVersions && Object.keys(reviewedVersions).length !== ids.size) return false;
      return accounts.every((p) => {
        if (reviewedVersions && !Object.hasOwn(reviewedVersions, p.instanceId)) return false;
        const compatibility = p.compatibilityAdvisory?.latestVersionStatus;
        return (
          p.availability !== "unavailable" &&
          compatibility !== "broken" &&
          compatibility !== "unsupported" &&
          reviewMatches(p) &&
          (!automatic ||
            p.instanceId === instanceId ||
            (p.version &&
              p.versionAdvisory?.canUpdate &&
              p.versionAdvisory.status === "behind_latest" &&
              p.versionAdvisory.latestVersion?.replace(/^v/, "") === automatic.version &&
              (!p.versionAdvisory.installationId ||
                p.versionAdvisory.installationId === targetKey)))
        );
      });
    };
    if ((expected || automatic) && (conflict || !matchesGroup(affected))) {
      if (automatic) return { providers: snapshots };
      return yield* new ServerProviderUpdateError({
        provider,
        reason: "The accounts sharing this installation changed. Review updates again.",
      });
    }
    // The lock may have waited behind another installation. Do not let a
    // newly attached, moved or replaced account inherit an earlier review.
    const groupIsCurrent = Effect.gen(function* () {
      if (!expected && !automatic) return true;
      const live = (yield* providerRegistry.getProviders).filter((p) => p.enabled && p.installed);
      const { sharing: group, conflict } = yield* sharingInstallation(live, true);
      return (
        !conflict &&
        group.length === affected.length &&
        affected.every((p) => group.some((other) => other.instanceId === p.instanceId)) &&
        matchesGroup(group)
      );
    });
    const stateFor = (candidate: ServerProvider, state: ServerProviderUpdateState | null) =>
      providerRegistry.setProviderMaintenanceActionState({
        instanceId: candidate.instanceId,
        action: "update",
        state,
      });
    const publish = (state: ServerProviderUpdateState | null) =>
      Effect.forEach(recipients, (p) => stateFor(p, state), { discard: true }).pipe(
        Effect.andThen(providerRegistry.getProviders),
      );
    const restore = Effect.forEach(recipients, (p) => stateFor(p, p.updateState ?? null), {
      discard: true,
    }).pipe(
      Effect.andThen(providerRegistry.getProviders),
      Effect.map((providers) => ({ providers })),
    );
    let queued = false;
    let settled = false;
    let startedAt: string | null = null;
    const finish = (
      status: "failed" | "succeeded" | "unchanged",
      message: string,
      output?: string | null,
    ) =>
      Effect.gen(function* () {
        const providers = yield* publish(
          makeUpdateState({
            status,
            startedAt,
            finishedAt: yield* nowIso,
            message,
            output: output ?? null,
          }),
        );
        settled = true;
        return { providers };
      }).pipe(Effect.uninterruptible);
    const changed = () =>
      automatic
        ? restore
        : finish("failed", "The provider installation changed. Refresh and try again.");
    const run = Effect.gen(function* () {
      if (automatic && !(yield* automatic.canStart)) return yield* restore;
      if (!(yield* reviewIsCurrent)) return yield* changed();
      startedAt = yield* nowIso;
      yield* publish(
        makeUpdateState({
          status: "running",
          startedAt,
          finishedAt: null,
          message: "Waiting for provider work to finish.",
        }),
      );
      const invoke = Effect.gen(function* () {
        const fresh = yield* providerRegistry.getProviderMaintenanceCapabilitiesForInstance(
          instanceId,
          provider,
          { fresh: true },
        );
        if (
          (fresh.update?.lockKey ?? fresh.managedUpdate?.lockKey) !== lockKey ||
          installationTargetKey(fresh) !== targetKey ||
          fresh.requireVerifiedLatestVersion !== initial.requireVerifiedLatestVersion ||
          fresh.managedUpdate?.installedVersion !== initial.managedUpdate?.installedVersion ||
          (fresh.managedRuntime && fresh.latestVersion !== initial.latestVersion)
        )
          return yield* changed();
        const account = (yield* providerRegistry.getProviders).find(
          (p) => p.instanceId === instanceId && p.driver === provider,
        );
        if (!account?.enabled || !account.installed || !reviewMatches(account))
          return yield* changed();
        if (Option.isSome(instances)) {
          const denial = yield* (
            instances.value.policyDenial?.(instanceId) ?? Effect.succeed(undefined)
          );
          if (denial) return yield* finish("failed", denial);
        }
        if (fresh.requireVerifiedLatestVersion && Option.isSome(settings)) {
          const enabled = yield* settings.value.getSettings.pipe(
            Effect.map((s) => s.enableProviderUpdateChecks),
            Effect.orElseSucceed(() => false),
          );
          if (!enabled)
            return yield* automatic
              ? restore
              : finish("failed", "Turn on provider update checks before updating this tool.");
        }
        const latest = yield* resolveLatestProviderVersion(fresh, { fresh: true }).pipe(
          Effect.provideService(HttpClient.HttpClient, httpClient),
        );
        const policy = Option.isSome(manifest)
          ? (yield* manifest.value.current).compatibility
          : undefined;
        if (!requested && fresh.requireVerifiedLatestVersion && !latest) {
          return yield* automatic
            ? restore
            : finish(
                "failed",
                "Could not verify the provider’s release channel. Check for updates and try again.",
              );
        }
        if (expected && latest !== expected.latestVersion) return yield* changed();
        const candidate = requested ?? latest;
        const recommendation =
          resolveProviderCompatibility(policy, provider, candidate) ??
          resolveProviderCompatibility(BUNDLED_MODEL_MANIFEST.compatibility, provider, candidate);
        const compatibility = recommendation?.status;
        if (
          requested !== undefined &&
          (compatibility !== "supported" ||
            recommendation?.recommendedVersion !== requested ||
            !makeTargetedProviderUpdateAction(fresh, requested))
        ) {
          return yield* finish(
            "failed",
            "This installer cannot install the requested version or it is no longer recommended.",
          );
        }
        const advised = requested ? undefined : account.compatibilityAdvisory?.latestVersionStatus;
        if (
          compatibility === "broken" ||
          compatibility === "unsupported" ||
          advised === "broken" ||
          advised === "unsupported"
        ) {
          return yield* automatic
            ? restore
            : finish(
                "failed",
                "The latest provider version is incompatible with this release of Tabs.",
              );
        }
        const managed = fresh.managedUpdate;
        const verifiedRelease =
          expected || automatic || managed || fresh.requireVerifiedLatestVersion;
        const compare = fresh.compareVersions ?? compareSemverVersions;
        const pin =
          requested ??
          automatic?.version ??
          (verifiedRelease ? latest?.replace(/^v/, "") : undefined);
        const pinnedCommand = pin ? makeTargetedProviderUpdateAction(fresh, pin) : null;
        const update = pinnedCommand ?? (automatic || requested ? null : fresh.update);
        if (!managed && !update) return yield* changed();
        const installedVersion = (p: ServerProvider) =>
          fresh.managedRuntime
            ? stableManagedVersion(provider, p.version)
            : p.version?.replace(/^v/, "");
        if (verifiedRelease) {
          // A second server can activate a different release while this one waits for its lock.
          if (
            !pin ||
            latest?.replace(/^v/, "") !== pin ||
            (automatic && !(yield* automatic.canStart))
          )
            return yield* changed();
          const observed = (yield* providerRegistry.refreshInstance(instanceId)).find(
            (p) => p.instanceId === instanceId && p.driver === provider,
          );
          const installed = observed && installedVersion(observed);
          if (
            !observed?.enabled ||
            !observed.installed ||
            !installed ||
            (managed && installed !== managed.installedVersion) ||
            compare(installed, pin) >= 0 ||
            !reviewMatches(observed) ||
            observed.compatibilityAdvisory?.latestVersionStatus === "broken" ||
            observed.compatibilityAdvisory?.latestVersionStatus === "unsupported"
          )
            return yield* changed();
          const current = yield* providerRegistry.getProviderMaintenanceCapabilitiesForInstance(
            instanceId,
            provider,
            { fresh: true },
          );
          if (
            installationTargetKey(current) !== targetKey ||
            current.managedUpdate?.installedVersion !== managed?.installedVersion ||
            current.requireVerifiedLatestVersion !== fresh.requireVerifiedLatestVersion ||
            (current.lookupLatestVersion
              ? (yield* resolveLatestProviderVersion(current, { fresh: true }).pipe(
                  Effect.provideService(HttpClient.HttpClient, httpClient),
                )) !== latest
              : (fresh.requireVerifiedLatestVersion || current.latestVersion !== undefined) &&
                current.latestVersion !== latest) ||
            !(yield* groupIsCurrent) ||
            !(yield* reviewIsCurrent) ||
            (automatic && !(yield* automatic.canStart))
          )
            return yield* changed();
        }
        const progress = (message: string) =>
          publish(
            makeUpdateState({
              status: "running",
              startedAt,
              finishedAt: null,
              message,
            }),
          ).pipe(Effect.asVoid);
        yield* progress("Updating provider.");
        let output: string | null = null;
        if (managed && pin) {
          yield* managed.run(pin, progress);
        } else if (update) {
          const result = yield* runMaintenanceCommand(
            update.resolvedExecutable ?? update.executable,
            update.args,
            update.env,
            update.lockKey,
          );
          output = commandOutput(result);
          if (result.exitCode !== 0 || result.timedOut)
            return yield* finish("failed", failureMessage(result), output);
        } else {
          return yield* changed();
        }
        (yield* CommandResolutionCache).clear();
        yield* progress("Verifying the installation.");
        const verified = yield* providerRegistry.getProviderMaintenanceCapabilitiesForInstance(
          instanceId,
          provider,
          { fresh: true },
        );
        yield* Effect.forEach(
          recipients.filter((p) => p.instanceId !== instanceId),
          (p) => providerRegistry.refreshInstance(p.instanceId),
          { concurrency: 4, discard: true },
        );
        const { providers: refreshed, verifiedProviders } = yield* verifyRefreshedProvider(
          provider,
          verified,
          instanceId,
        );
        const checked = verifiedProviders[0];
        const couldNotVerify =
          !checked ||
          !isStillInstalled(checked) ||
          failsToStart(checked) ||
          (pin && installedVersion(checked) !== pin) ||
          ((expected || automatic) &&
            affected.some((sibling) => {
              if (sibling.instanceId === instanceId) return false;
              const active = refreshed.find(
                (p) => p.instanceId === sibling.instanceId && p.driver === provider,
              );
              return (
                !active?.enabled ||
                !active.installed ||
                failsToStart(active) ||
                installedVersion(active) !== pin
              );
            })) ||
          (verifiedRelease && !sameActivatedInstallation(fresh, verified)) ||
          !(yield* reviewIsCurrent) ||
          (account.version && !checked.version);
        const stillOutdated =
          !pin &&
          checked &&
          (isOutdatedProvider(checked) ||
            (checked.version && latest && compare(checked.version, latest) < 0));
        return yield* finish(
          couldNotVerify || stillOutdated ? "unchanged" : "succeeded",
          couldNotVerify
            ? "Update completed, but Tabs could not verify that the provider can start."
            : stillOutdated
              ? "Update completed, but Tabs still detects an outdated provider version."
              : "Provider updated.",
          output,
        );
      });
      if (Option.isNone(gate)) return yield* invoke;
      return yield* gate.value.update(
        sharing.map((p) => p.instanceId),
        invoke,
        ProviderInstallationGate.installingIdentity(initial),
        {
          drainTimeout: Duration.seconds(5),
          onTimeout: automatic
            ? restore
            : finish(
                "failed",
                "This provider is still in use. Wait for active turns to finish, then try again.",
              ),
        },
      );
    }).pipe(
      Effect.catchCause((cause) => {
        if (Cause.hasInterruptsOnly(cause)) return Effect.interrupt;
        return finish(
          "failed",
          "The provider update could not finish. Check the installation and try again.",
        );
      }),
    );
    const operation = yield* commandCoordinator
      .withCommandLock({
        targetKey,
        lockKey,
        onQueued: Effect.gen(function* () {
          queued = true;
          yield* publish(
            makeUpdateState({
              status: "queued",
              startedAt: null,
              finishedAt: null,
              message: "Waiting for another provider update to finish.",
            }),
          );
        }),
        run,
      })
      .pipe(
        Effect.onError(() =>
          Effect.suspend(() =>
            !queued || settled
              ? Effect.void
              : automatic
                ? restore.pipe(Effect.asVoid)
                : finish("failed", "The update stopped before it finished.").pipe(Effect.asVoid),
          ),
        ),
        Effect.mapError(
          (error) => new ServerProviderUpdateError({ provider, reason: error.reason }),
        ),
        Effect.forkIn(scope),
      );
    return yield* Fiber.join(operation);
  });

  const installProvider: ProviderMaintenanceRunnerShape["installProvider"] = Effect.fn(
    "ProviderMaintenanceRunner.installProvider",
  )(function* (target) {
    const provider = typeof target === "string" ? target : target.provider;
    const instanceId =
      typeof target === "string"
        ? defaultInstanceIdForDriver(provider)
        : (target.instanceId ?? defaultInstanceIdForDriver(provider));
    const reason = disallowedDriverReason(policy, provider);
    if (reason !== undefined) return yield* new ServerProviderUpdateError({ provider, reason });
    const owner = Option.isSome(instances)
      ? yield* instances.value.getInstance(instanceId)
      : undefined;
    if (Option.isSome(instances) && owner?.driverKind !== provider) {
      return yield* new ServerProviderUpdateError({
        provider,
        reason: "The provider account changed. Reopen setup.",
      });
    }
    const verifyOwner = Effect.gen(function* () {
      if (Option.isNone(instances)) return;
      const denial = yield* instances.value.policyDenial?.(instanceId) ?? Effect.succeed(undefined);
      if (denial || (yield* instances.value.getInstance(instanceId)) !== owner) {
        return yield* new ServerProviderUpdateError({
          provider,
          reason: denial ?? "The provider account changed while the installation was queued.",
        });
      }
    });
    const managedAntigravity = (provider as unknown as string) === "antigravity";
    const command = resolveInstallCommand(provider);
    if (!managedAntigravity && !command) {
      return yield* new ServerProviderUpdateError({
        provider,
        reason: "This provider does not support one-click install.",
      });
    }

    const targetKey = `instance:${instanceId}`;
    const setUpdateState = (state: ServerProviderUpdateState | null) =>
      providerRegistry.setProviderMaintenanceActionState({
        instanceId,
        action: "update",
        state,
      });
    const setQueuedState = setUpdateState(
      makeUpdateState({
        status: "queued",
        startedAt: null,
        finishedAt: null,
        message: "Waiting for another provider task to finish.",
      }),
    ).pipe(Effect.asVoid);

    const runProviderInstall = Effect.fn("ProviderMaintenanceRunner.runProviderInstall")(
      function* () {
        const finish = (state: ServerProviderUpdateState) =>
          setUpdateState(state).pipe(Effect.map((providers) => ({ providers })));
        const startedAtRef = yield* Ref.make<string | null>(null);

        const runCommandAndRefresh = Effect.fn("ProviderMaintenanceRunner.runInstallCommand")(
          function* () {
            const startedAt = yield* nowIso;
            yield* Ref.set(startedAtRef, startedAt);
            yield* setUpdateState(
              makeUpdateState({
                status: "running",
                startedAt,
                finishedAt: null,
                message: "Installing provider.",
              }),
            );

            if (managedAntigravity) {
              if (Option.isNone(antigravityInstallation)) {
                return yield* new ServerProviderUpdateError({
                  provider,
                  reason: "The managed Antigravity installer is unavailable in this environment.",
                });
              }
              yield* verifyOwner;
              let installedState = yield* antigravityInstallation.value.start;
              if (
                installedState.phase === "downloading" ||
                installedState.phase === "extracting" ||
                installedState.phase === "verifying"
              ) {
                const operationId = installedState.operationId;
                if (!operationId)
                  return yield* new ServerProviderUpdateError({
                    provider,
                    reason: "Antigravity did not start an installation.",
                  });
                const completed = yield* antigravityInstallation.value.changes.pipe(
                  Stream.takeWhile((state) => state.operationId === operationId),
                  Stream.filter(
                    (state) =>
                      state.phase === "succeeded" ||
                      state.phase === "failed" ||
                      state.phase === "cancelled",
                  ),
                  Stream.runHead,
                  Effect.timeoutOption(Duration.millis(UPDATE_TIMEOUT_MS)),
                );
                if (Option.isSome(completed) && Option.isNone(completed.value)) {
                  return yield* new ServerProviderUpdateError({
                    provider,
                    reason: "Antigravity installation was replaced. Refresh and try again.",
                  });
                }
                if (Option.isNone(completed) || Option.isNone(completed.value)) {
                  return yield* new ServerProviderUpdateError({
                    provider,
                    reason: "Antigravity installation did not finish within five minutes.",
                  });
                }
                installedState = completed.value.value;
              }
              if (installedState.phase !== "succeeded") {
                return yield* new ServerProviderUpdateError({
                  provider,
                  reason: installedState.message ?? "Antigravity installation did not succeed.",
                });
              }
              yield* verifyOwner;
              (yield* CommandResolutionCache).clear();
              const providers = yield* providerRegistry.refreshInstance(instanceId);
              const installed =
                installedState.phase === "succeeded" &&
                providers.some(
                  (candidate) =>
                    candidate.driver === provider &&
                    candidate.instanceId === instanceId &&
                    candidate.installed,
                );
              return yield* finish(
                makeUpdateState({
                  status: installed ? "succeeded" : "unchanged",
                  startedAt,
                  finishedAt: yield* nowIso,
                  message: installed
                    ? `Antigravity ACP ${installedState.installedVersion ?? "runtime"} installed and verified.`
                    : "The managed runtime was installed, but Tabs could not activate it for this provider instance.",
                }),
              );
            }

            const result = yield* ProviderInstallationGate.updateWhenGated(
              [instanceId],
              verifyOwner.pipe(
                Effect.andThen(runMaintenanceCommand(command!.executable, command!.args)),
              ),
            );
            const finishedAt = yield* nowIso;
            if (result.timedOut || result.exitCode !== 0) {
              return yield* finish(
                makeUpdateState({
                  status: "failed",
                  startedAt,
                  finishedAt,
                  message: result.timedOut
                    ? "Install timed out."
                    : `Install command exited with code ${result.exitCode}.`,
                  output: commandOutput(result),
                }),
              );
            }

            yield* verifyOwner;
            (yield* CommandResolutionCache).clear();
            const providers = yield* providerRegistry.refreshInstance(instanceId);
            const installed = providers.some(
              (candidate) =>
                candidate.driver === provider &&
                candidate.instanceId === instanceId &&
                candidate.installed,
            );
            return yield* finish(
              makeUpdateState({
                status: installed ? "succeeded" : "unchanged",
                startedAt,
                finishedAt,
                message: installed
                  ? "Provider installed."
                  : "Install command completed, but Tabs could not detect the provider. You may need to restart.",
                output: commandOutput(result),
              }),
            );
          },
        );

        const recordFailedInstall = Effect.fn("ProviderMaintenanceRunner.recordFailedInstall")(
          function* (cause: Cause.Cause<unknown>) {
            const failure = Cause.squash(cause);
            const startedAt = yield* Ref.get(startedAtRef);
            return yield* finish(
              makeUpdateState({
                status: "failed",
                startedAt,
                finishedAt: yield* nowIso,
                message: failure instanceof Error ? failure.message : "Install command failed.",
                output: null,
              }),
            );
          },
        );

        return yield* runCommandAndRefresh().pipe(Effect.catchCause(recordFailedInstall));
      },
    );

    const operation = yield* commandCoordinator
      .withCommandLock({
        targetKey,
        lockKey: managedAntigravity ? "antigravity-managed-runtime" : command!.lockKey,
        onQueued: setQueuedState,
        run: runProviderInstall(),
      })
      .pipe(
        Effect.mapError((error) =>
          isServerProviderUpdateError(error)
            ? new ServerProviderUpdateError({
                provider,
                reason: error.reason,
              })
            : error,
        ),
        Effect.forkIn(scope),
      );
    return yield* Fiber.join(operation);
  });

  return ProviderMaintenanceRunner.of({
    checkForUpdates,
    updateProvider,
    installProvider,
  });
});

export const layer = Layer.effect(ProviderMaintenanceRunner, make());

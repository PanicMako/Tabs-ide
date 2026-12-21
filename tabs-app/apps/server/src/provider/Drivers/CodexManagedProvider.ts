// Managed update integration adapted from T3 Code, Copyright (c) 2026 T3 Tools Inc. (MIT).
import {
  ProviderDriverKind,
  ProviderSetupError,
  TextGenerationError,
  type CodexSettings,
  type ProviderInstallState,
  type ServerProvider,
  type ServerSettings,
} from "@tabs/contracts";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as Option from "effect/Option";
import { ChildProcessSpawner } from "effect/unstable/process";
import { makeCodexTextGeneration } from "../../textGeneration/CodexTextGeneration.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { chatGptModels } from "../CodexChatGptModels.ts";
import type { CodexExecutable } from "../CodexInstallation.ts";
import { makeCodexManagedRuntime } from "../CodexManagedRuntime.ts";
import { ProviderDriverError } from "../Errors.ts";
import { createCodexAdapterV2 } from "../../orchestration-v2/Adapters/CodexAdapterV2.ts";
import {
  checkCodexProviderStatus,
  makePendingCodexProvider,
  probeCodexSkillsForCwd,
} from "../CodexProvider.ts";
import { makeManagedServerProvider } from "../makeManagedServerProvider.ts";
import { managedRuntimeCapabilities, withManagedAdvisory } from "../managedProviderMaintenance.ts";
import { makeManualOnlyProviderMaintenanceCapabilities } from "../providerMaintenance.ts";
import { ProviderRuntimeGeneration } from "../ProviderRuntimeGeneration.ts";
import { vendorProviderEnvironment } from "../ProviderInstanceEnvironment.ts";
import { type ProviderDriverCreateInput, type ProviderInstance } from "../ProviderDriver.ts";
import { codexContinuationIdentity } from "./CodexHomeLayout.ts";
import { withInstanceIdentity } from "./instanceIdentity.ts";
import { HttpClient } from "effect/unstable/http";
const DRIVER = ProviderDriverKind.make("codex");
const manualMaintenance = makeManualOnlyProviderMaintenanceCapabilities({
  provider: DRIVER,
  packageName: null,
});
const installing = (state: ProviderInstallState) =>
  ["downloading", "extracting", "verifying"].includes(state.phase);

export const makeManagedCodexProvider = Effect.fn("makeManagedCodexProvider")(function* (
  input: ProviderDriverCreateInput<CodexSettings>,
) {
  const { instanceId, enabled, displayName, accentColor, config } = input;
  const http = yield* HttpClient.HttpClient;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const settings = yield* ServerSettingsService;
  const providerScope = yield* Effect.scope;
  const canManage =
    enabled &&
    (yield* ProviderRuntimeGeneration) === "v2" &&
    config.setupMode === "managed" &&
    ["", "codex"].includes(config.binaryPath.trim());
  const checksEnabled = (current: ServerSettings) =>
    canManage && current.enableProviderUpdateChecks;
  const updateChecksEnabled = settings.getSettings.pipe(
    Effect.map(checksEnabled),
    Effect.orElseSucceed(() => false),
  );
  const runtime = yield* makeCodexManagedRuntime({
    instanceId,
    enabled,
    config,
    environment: yield* vendorProviderEnvironment(input.environment),
  });
  const continuationIdentity = codexContinuationIdentity(runtime.homeLayout);
  const installation = runtime.installation;
  // A local launcher can become available while the managed copy is still installed.
  // Reconfirm ownership against the executable that this instance actually resolves.
  const activeManagedState = (executable: CodexExecutable) =>
    Effect.gen(function* () {
      if (executable.source !== "managed" || !(yield* updateChecksEnabled)) return;
      const state = yield* installation.state;
      if (
        state.driver === DRIVER &&
        state.source === "managed" &&
        state.installedVersion === executable.version &&
        (state.executablePath == null || state.executablePath === executable.executablePath)
      )
        return state;
    });
  const resolveMaintenance = () =>
    Effect.gen(function* () {
      if (!(yield* updateChecksEnabled)) return manualMaintenance;
      const executable = yield* installation.resolve().pipe(Effect.option);
      if (Option.isNone(executable)) return manualMaintenance;
      const state = yield* activeManagedState(executable.value);
      return state ? managedRuntimeCapabilities(installation, state) : manualMaintenance;
    });
  const stamp = withInstanceIdentity({
    instanceId,
    driverKind: DRIVER,
    displayName,
    accentColor,
    continuationGroupKey: continuationIdentity.continuationKey,
  });
  const setup = { canAuthenticate: true, canInstall: true };
  const runtimePaths = {
    homePath: runtime.homeLayout.sharedHomePath,
    shadowHomePath: runtime.homeLayout.mode === "authOverlay" ? runtime.homePath : null,
  };
  const pending = makePendingCodexProvider({ ...config, enabled, customModels: [] }).pipe(
    Effect.map((draft) =>
      stamp({
        ...draft,
        models: [],
        setup,
        runtimePaths,
      }),
    ),
  );
  const check = Effect.gen(function* () {
    const base = yield* pending;
    if (!enabled) return base;
    const executable = yield* installation.resolve().pipe(Effect.option);
    if (Option.isNone(executable))
      return {
        ...base,
        installed: false,
        models: [],
        message: "Set up Codex to get started.",
        auth: { status: "unauthenticated" as const },
      };
    const active = activeManagedState(executable.value);
    const state = yield* active;
    if (state && !installing(state))
      yield* installation.checkForUpdate.pipe(
        Effect.ignoreCause({ log: true }),
        Effect.forkIn(providerScope),
      );
    // Authentication and model discovery can outlive a release check or a settings change.
    const advise = (snapshot: ServerProvider) =>
      active.pipe(
        Effect.map((current) =>
          current
            ? withManagedAdvisory(snapshot, managedRuntimeCapabilities(installation, current))
            : snapshot,
        ),
      );
    const saved = yield* runtime.auth.read.pipe(Effect.orElseSucceed(() => Option.none()));
    if (Option.isSome(saved) && !saved.value.scopes.includes("chatgpt.tokens.use.direct"))
      return yield* advise({
        ...base,
        installed: true,
        version: executable.value.version,
        models: [],
        message:
          "Signed in with ChatGPT, but token sharing is disabled. Sign in again and enable token sharing, or use another provider.",
        auth: {
          status: "unauthenticated" as const,
          label: "ChatGPT",
          ...(saved.value.email?.trim() ? { email: saved.value.email.trim() } : {}),
        },
      });
    if (Option.isNone(saved))
      return yield* advise({
        ...base,
        installed: true,
        version: executable.value.version,
        models: [],
        message: "Sign in with ChatGPT to use Codex.",
        auth: { status: "unauthenticated" as const },
      });
    const usageLimits = {
      checkedAt: base.checkedAt,
      windows: [],
      unavailable: {
        reason: "unsupported" as const,
        message:
          "ChatGPT tracks subscription usage across connected apps. Open Usage settings with the account you connected to Codex.",
      },
      externalUsage: { label: "ChatGPT usage", url: "https://chatgpt.com/#settings/Usage" },
    };
    const managedAuth = {
      subscriptionSharing: true,
      profileId: saved.value.clientId,
      status: "authenticated" as const,
      type: "chatgpt",
      label: "ChatGPT",
      ...(saved.value.email?.trim() ? { email: saved.value.email.trim() } : {}),
    };
    return yield* runtime.auth.controller.withAccess!(runtime.resolve).pipe(
      Effect.flatMap((effective) =>
        Effect.gen(function* () {
          const draft = yield* checkCodexProviderStatus(
            effective.config,
            undefined,
            effective.environment,
            managedAuth,
          );
          const credentials = yield* runtime.auth.access;
          // Another server can replace the saved profile while the native probe runs.
          // Never send that account's token with the launch profile's catalog labels.
          if (
            (yield* runtime.auth.profileKey(credentials)) !== effective.revision ||
            (yield* runtime.auth.profileKey(saved.value)) !== effective.revision
          )
            return yield* new ProviderSetupError({
              instanceId,
              operation: "models",
              detail: "The ChatGPT connection changed while checking Codex. Retry.",
            });
          const models = yield* chatGptModels(credentials.accessToken, draft.models).pipe(
            Effect.provideService(HttpClient.HttpClient, http),
          );
          return { ...draft, models };
        }),
      ),
      Effect.map((draft) =>
        stamp({
          ...draft,
          auth: managedAuth,
          // A failed health probe can include the private executable path. The
          // installation was resolved independently, so it can still be updated.
          ...(executable.value.source === "managed" && draft.status === "error"
            ? {
                installed: true,
                message:
                  "Could not check managed Codex. Retry or review the installation in provider settings.",
              }
            : {}),
          version:
            executable.value.source === "managed"
              ? executable.value.version
              : (draft.version ?? executable.value.version),
          usageLimits,
          models: draft.models.map((model) => ({
            ...model,
            ...(model.capabilities
              ? {
                  capabilities: {
                    ...model.capabilities,
                    optionDescriptors: (model.capabilities.optionDescriptors ?? []).filter(
                      (option) => option.id !== "serviceTier",
                    ),
                  },
                }
              : {}),
          })),
          setup,
          runtimePaths,
          ...(draft.slashCommands
            ? {
                slashCommands: draft.slashCommands.filter((command) => command.name !== "feedback"),
              }
            : {}),
        }),
      ),
      Effect.catch(() =>
        runtime.auth.read.pipe(
          Effect.orElseSucceed(() => Option.none()),
          Effect.map((current) => ({
            ...base,
            installed: true,
            version: executable.value.version,
            models: [],
            auth: {
              status:
                Option.isSome(current) && current.value.scopes.includes("chatgpt.tokens.use.direct")
                  ? ("authenticated" as const)
                  : ("unauthenticated" as const),
              label: "ChatGPT",
              ...(Option.isSome(current) &&
              current.value.scopes.includes("chatgpt.tokens.use.direct")
                ? { subscriptionSharing: true, profileId: current.value.clientId }
                : {}),
              ...(Option.isSome(current) && current.value.email?.trim()
                ? { email: current.value.email.trim() }
                : {}),
            },
            ...(Option.isSome(current) && current.value.scopes.includes("chatgpt.tokens.use.direct")
              ? { usageLimits }
              : {}),
            message: "Could not check Codex right now. Retry, or reconnect in provider settings.",
          })),
        ),
      ),
      Effect.scoped,
      Effect.flatMap(advise),
    );
  }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));
  const settingChanges = canManage ? yield* settings.subscribeChanges : Stream.empty;
  const snapshot = yield* makeManagedServerProvider({
    resolveMaintenance,
    getSettings: updateChecksEnabled,
    streamSettings: settingChanges.pipe(Stream.map(checksEnabled)),
    haveSettingsChanged: (previous, next) => previous !== next,
    initialSnapshot: () => pending,
    checkProvider: check,
  }).pipe(
    Effect.mapError(
      (cause) =>
        new ProviderDriverError({
          driver: DRIVER,
          instanceId,
          detail: "Could not prepare managed Codex.",
          cause,
        }),
    ),
  );
  if (canManage) {
    // SubscriptionRef replays the current state. Ignore byte counters and repeated phases,
    // but restore the update action if an installation fails or is cancelled.
    yield* installation.changes.pipe(
      Stream.changesWith(
        (previous, next) =>
          previous.version === next.version &&
          previous.installedVersion === next.installedVersion &&
          previous.source === next.source &&
          previous.executablePath === next.executablePath &&
          installing(previous) === installing(next),
      ),
      Stream.drop(1),
      Stream.runForEach(() => snapshot.refresh.pipe(Effect.ignoreCause({ log: true }))),
      Effect.forkScoped({ startImmediately: true }),
    );
  }
  yield* runtime.auth.controller.subscribe("managed-codex-snapshot").pipe(
    // Disconnect also publishes idle when a saved account has no active sign-in flow.
    Stream.filter((state) => ["idle", "succeeded", "failed", "cancelled"].includes(state.phase)),
    // Sign-out closes the scope of an in-flight probe, which fails that refresh
    // with an interrupt. Keep listening so the sign-out's own idle still refreshes.
    Stream.runForEach(() => snapshot.refresh.pipe(Effect.ignoreCause({ log: true }))),
    Effect.forkScoped,
  );
  const resolveRuntime = runtime.auth.controller.withAccess!(runtime.resolve);
  // Launch settings resolve per session from the signed-in token. The registry
  // already wraps openSession in withAccess, so resolve without re-entering it.
  const orchestrationAdapter = yield* createCodexAdapterV2(input, {
    onUsageLimits: (update) => snapshot.applyUsageLimits(update),
    resolveRuntime: runtime.resolve,
  }).pipe(
    Effect.mapError(
      (cause) =>
        new ProviderDriverError({
          driver: DRIVER,
          instanceId,
          detail: "Failed to build Codex orchestration adapter.",
          cause,
        }),
    ),
  );
  const nativeGeneration = yield* makeCodexTextGeneration(
    config,
    yield* vendorProviderEnvironment(input.environment),
  );
  const protect = <A, R = never>(
    operation: string,
    effect: Effect.Effect<A, TextGenerationError, R>,
  ): Effect.Effect<A, TextGenerationError, R> =>
    (runtime.auth.controller.withAccess
      ? runtime.auth.controller.withAccess(effect as any)
      : effect
    ).pipe(
      Effect.scoped,
      Effect.mapError(
        (cause: any) =>
          new TextGenerationError({
            operation,
            detail: "detail" in cause ? cause.detail : "Codex text generation failed.",
          }),
      ),
    ) as Effect.Effect<A, TextGenerationError, R>;
  const textGeneration: ProviderInstance["textGeneration"] = {
    generateCommitMessage: (value) =>
      protect("generateCommitMessage", nativeGeneration.generateCommitMessage(value)),
    generatePrContent: (value) =>
      protect("generatePrContent", nativeGeneration.generatePrContent(value)),
    generateBranchName: (value) =>
      protect("generateBranchName", nativeGeneration.generateBranchName(value)),
    generateThreadTitle: (value) =>
      protect("generateThreadTitle", nativeGeneration.generateThreadTitle(value)),
    generateDiffSummary: (value) =>
      protect("generateDiffSummary", nativeGeneration.generateDiffSummary(value)),
    generateStructuredTesting: (value) =>
      protect("generateStructuredTesting", nativeGeneration.generateStructuredTesting(value)),
  };
  return {
    instanceId,
    driverKind: DRIVER,
    continuationIdentity,
    displayName,
    accentColor,
    enabled,
    snapshot,
    orchestrationAdapter,
    textGeneration,
    auth: runtime.auth.controller,
    snapshotForCwd: (cwd: string) =>
      enabled
        ? resolveRuntime.pipe(
            Effect.flatMap((effective) =>
              probeCodexSkillsForCwd({
                binaryPath: effective.config.binaryPath,
                homePath: effective.config.homePath,
                launchArgs: effective.config.launchArgs,
                cwd,
                environment: effective.environment,
              }),
            ),
            Effect.flatMap((skills) =>
              snapshot.getSnapshot.pipe(Effect.map((draft) => ({ ...draft, skills }))),
            ),
            Effect.scoped,
            Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
            Effect.catch(() => snapshot.getSnapshot),
          )
        : snapshot.getSnapshot,
  } satisfies ProviderInstance;
});

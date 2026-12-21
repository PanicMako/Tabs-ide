// Adapted from T3 Code. Copyright (c) 2026 T3 Tools Inc. MIT license.
import {
  AntigravitySettings,
  ClaudeSettings,
  CodexSettings,
  ProviderDriverKind,
  type ProviderInstallCancelInput,
  type ProviderInstallStartInput,
  type ProviderInstallState,
  type ProviderInstanceId,
  ProviderSetupError,
  type ProviderSetupInput,
  type ServerSettings as Settings,
} from "@tabs/contracts";
import { HostProcessEnvironment } from "@tabs/shared/hostProcess";
import { CommandResolutionCache, resolveCommandPath } from "@tabs/shared/shell";
import type { VendorCliInstallDriver } from "@tabs/shared/vendorCliInstall";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as ServerSettings from "../serverSettings.ts";
import * as AntigravityInstallation from "./AntigravityInstallation.ts";
import * as CodexInstallation from "./CodexInstallation.ts";
import * as VendorCliInstallation from "./VendorCliInstallation.ts";
import { providerAccountVersions } from "./ProviderAccountEdit.ts";
import { deriveProviderInstanceConfigMap } from "./ProviderInstanceRegistryHydration.ts";
import * as ProviderInstanceRegistry from "./ProviderInstanceRegistry.ts";
import * as ProviderRegistry from "./ProviderRegistry.ts";
import { vendorProviderEnvironment } from "./ProviderInstanceEnvironment.ts";
import { resolveInstanceEnvironment } from "./ProviderInstanceSecrets.ts";
import { installerEnvironment } from "./providerInstallationIdentity.ts";

const ANTIGRAVITY = ProviderDriverKind.make("antigravity");
const CODEX = ProviderDriverKind.make("codex");
const CLAUDE = ProviderDriverKind.make("claudeAgent");
const hasBinaryPath = Schema.is(Schema.Struct({ binaryPath: Schema.String }));
const decodeCodexSettings = Schema.decodeUnknownEffect(CodexSettings);
const decodeAntigravitySettings = Schema.decodeUnknownEffect(AntigravitySettings);
const decodeClaudeSettings = Schema.decodeUnknownEffect(ClaudeSettings);
const isRunning = ({ phase }: ProviderInstallState) =>
  phase === "downloading" || phase === "extracting" || phase === "verifying";
const publicState = ({
  executablePath: _path,
  ...state
}: ProviderInstallState): ProviderInstallState => state;

type InstallationError =
  | AntigravityInstallation.AntigravityInstallationError
  | CodexInstallation.CodexInstallationError
  | VendorCliInstallation.VendorCliInstallationError;

const failure = (instanceId: ProviderInstanceId) => (error: InstallationError) =>
  new ProviderSetupError({ instanceId, operation: error.operation, detail: error.detail });

const succeededOnce = (changes: Stream.Stream<ProviderInstallState>) =>
  changes.pipe(
    Stream.filter((state) => state.operationId !== null && state.phase === "succeeded"),
    Stream.changesWith((previous, next) => previous.operationId === next.operationId),
  );

/** Owned by the server, so a completed install refreshes every account even after disconnect. */
export const watchProviderInstallations = Effect.fn("watchProviderInstallations")(function* () {
  const antigravity = yield* AntigravityInstallation.AntigravityInstallation;
  const codex = yield* CodexInstallation.CodexInstallation;
  const vendor = yield* VendorCliInstallation.VendorCliInstallation;
  const instances = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
  const providers = yield* ProviderRegistry.ProviderRegistry;
  const settings = yield* ServerSettings.ServerSettingsService;
  const cache = yield* CommandResolutionCache;
  const refresh = Effect.fnUntraced(function* (state: ProviderInstallState) {
    cache.clear();
    const entries = deriveProviderInstanceConfigMap(yield* settings.getSettings);
    for (const instance of yield* instances.listInstances) {
      if (instance.driverKind !== state.driver) continue;
      if (instance.enabled && state.driver === ANTIGRAVITY && instance.refreshModels) {
        const config = entries[instance.instanceId]?.config;
        if (hasBinaryPath(config) && config.binaryPath.trim()) continue;
        yield* instance.refreshModels().pipe(Effect.ignore({ log: true }));
      }
      yield* instance.invalidateCaches ?? Effect.void;
      yield* providers.refreshInstance(instance.instanceId);
    }
  });
  for (const changes of [
    codex.changes,
    antigravity.changes,
    vendor.changes("codex"),
    vendor.changes("claudeAgent"),
    // Managed fallback success is already observed through the managed service.
    vendor.changes("antigravity").pipe(Stream.filter((state) => state.source === "local")),
  ]) {
    yield* succeededOnce(changes).pipe(
      Stream.runForEach((state) => refresh(state).pipe(Effect.ignore({ log: true }))),
      Effect.forkScoped,
    );
  }
});

/** Resolve the live account on the machine that owns the installation. */
export const makeProviderInstallation = Effect.fn("makeProviderInstallation")(function* () {
  const antigravity = yield* AntigravityInstallation.AntigravityInstallation;
  const codex = yield* CodexInstallation.CodexInstallation;
  const vendor = Option.getOrUndefined(
    yield* Effect.serviceOption(VendorCliInstallation.VendorCliInstallation),
  );
  const instances = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
  const providers = yield* ProviderRegistry.ProviderRegistry;
  const settings = yield* ServerSettings.ServerSettingsService;
  const host = yield* HostProcessEnvironment;

  const target = Effect.fn("ProviderInstallation.target")(function* (
    instanceId: ProviderInstanceId,
    operation: string,
    snapshot?: Settings,
  ) {
    const error = (detail: string) => new ProviderSetupError({ instanceId, operation, detail });
    const reason = yield* instances.policyDenial?.(instanceId) ?? Effect.succeed(undefined);
    if (reason !== undefined) return yield* error(reason);
    const instance = yield* instances.getInstance(instanceId);
    const driver = instance?.driverKind;
    if (driver !== ANTIGRAVITY && driver !== CODEX && driver !== CLAUDE) {
      return yield* error("Installation is not available for this provider instance.");
    }
    const current =
      snapshot ??
      (yield* settings.getSettings.pipe(
        Effect.mapError(() => error("Could not read provider installation settings.")),
      ));
    const entries = deriveProviderInstanceConfigMap(current);
    const entry = entries[instanceId];
    if (!entry || entry.driver !== driver)
      return yield* error("The provider account changed. Reopen setup.");
    const invalid = () => error("The provider instance configuration is invalid.");
    const config =
      driver === CLAUDE
        ? yield* decodeClaudeSettings(entry.config ?? {}).pipe(Effect.mapError(invalid))
        : driver === CODEX
          ? yield* decodeCodexSettings(entry.config ?? {}).pipe(Effect.mapError(invalid))
          : yield* decodeAntigravitySettings(entry.config ?? {}).pipe(Effect.mapError(invalid));
    const binary = config.binaryPath.trim();
    const custom =
      !!binary && binary !== (driver === CODEX ? "codex" : driver === CLAUDE ? "claude" : "");
    if (custom && (operation === "install" || operation === "remove-install")) {
      return yield* error(
        "This instance uses a custom executable. Clear its binary path to manage installation in Tabs.",
      );
    }
    const managedCodex =
      driver === CODEX && "setupMode" in config && config.setupMode === "managed";
    const managed = managedCodex ? codex : driver === ANTIGRAVITY ? antigravity : undefined;
    const vendorDriver: VendorCliInstallDriver =
      driver === CODEX ? "codex" : driver === CLAUDE ? "claudeAgent" : "antigravity";
    return { driver, entries, entry, error, managed, vendorDriver, custom, current };
  });

  const launch = Effect.fn("ProviderInstallation.launch")(function* (
    input: ProviderInstallStartInput,
    current: Settings,
  ) {
    const { instanceId, accountVersion, installer = "managed" } = input;
    const { entry, error, managed, vendorDriver } = yield* target(instanceId, "install", current);
    if (
      (input.installer !== undefined || accountVersion !== undefined) &&
      (!accountVersion || accountVersion !== providerAccountVersions(current)[instanceId])
    ) {
      return yield* error("The provider account changed. Reopen setup before installing.");
    }
    // Old clients only consented to a private download. Never run a vendor script implicitly.
    if (installer === "managed") {
      if (!managed)
        return yield* error(
          "Choose managed setup or confirm the vendor installer in provider settings.",
        );
      if (
        vendorDriver === "antigravity" &&
        vendor &&
        isRunning(yield* vendor.state(vendorDriver))
      ) {
        return yield* error("An Antigravity installation is already in progress.");
      }
      return yield* managed.start.pipe(Effect.mapError(failure(instanceId)));
    }
    if (
      !vendor ||
      managed === codex ||
      (vendorDriver === "antigravity") !== (installer === "vendorWithFallback")
    ) {
      return yield* error("This account does not support the selected installer.");
    }
    // Do not retrieve secrets or let account overrides add hooks, credentials, or proxy settings.
    const locations = [];
    for (const variable of entry.environment ?? []) {
      if (!/^(?:HOME|USERPROFILE|LOCALAPPDATA|PATH)$/i.test(variable.name)) continue;
      if (
        variable.sensitive ||
        variable.valueRedacted ||
        typeof variable.value !== "string" ||
        !variable.value.trim()
      ) {
        return yield* error(
          "This account has a private or empty installation path. Install its CLI manually.",
        );
      }
      locations.push({ ...variable, value: variable.value });
    }
    const env = yield* vendorProviderEnvironment(locations, installerEnvironment(host));
    if (vendorDriver !== "antigravity") {
      return yield* vendor
        .start({ driver: vendorDriver, env })
        .pipe(Effect.mapError(failure(instanceId)));
    }
    const runtime = yield* antigravity.state;
    if (isRunning(runtime)) return yield* error("Antigravity setup is already running.");
    // A partial or existing private runtime is repaired in place. The caller explicitly
    // consented to that download, and no second host installation is needed.
    if (runtime.canRemove) {
      return yield* antigravity.start.pipe(Effect.mapError(failure(instanceId)));
    }
    const verify = antigravity.resolveCompatiblePath(env).pipe(
      Effect.mapError(
        (cause) =>
          new VendorCliInstallation.VendorCliInstallationError({
            driver: "antigravity",
            operation: "verify",
            detail: cause.detail,
          }),
      ),
      Effect.filterOrFail(
        (executable) => executable !== null,
        () =>
          new VendorCliInstallation.VendorCliInstallationError({
            driver: "antigravity",
            operation: "verify",
            detail: "No compatible Antigravity CLI is on PATH.",
          }),
      ),
    );
    return yield* vendor
      .start({ driver: vendorDriver, env, verify, fallback: antigravity })
      .pipe(Effect.mapError(failure(instanceId)));
  });

  const start = (input: ProviderInstallStartInput) =>
    settings
      .withSettingsSnapshot((snapshot) => launch(input, snapshot))
      .pipe(
        Effect.catchTags({
          ServerSettingsError: () =>
            Effect.fail(
              new ProviderSetupError({
                instanceId: input.instanceId,
                operation: "install",
                detail: "Could not read provider installation settings.",
              }),
            ),
        }),
        Effect.map(publicState),
      );

  const cancel = Effect.fn("ProviderInstallation.cancel")(function* (
    input: ProviderInstallCancelInput,
  ) {
    const { instanceId, operationId } = input;
    const { managed, vendorDriver, error } = yield* target(instanceId, "cancel-install");
    if (
      vendor &&
      managed !== codex &&
      (yield* vendor.state(vendorDriver)).operationId === operationId
    ) {
      return yield* vendor
        .cancel(vendorDriver, operationId)
        .pipe(Effect.mapError(failure(instanceId)), Effect.map(publicState));
    }
    if (!managed) return yield* error("The installation is no longer current.");
    return yield* managed
      .cancel(operationId)
      .pipe(Effect.mapError(failure(instanceId)), Effect.map(publicState));
  });

  const subscribe = (input: ProviderSetupInput) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const { managed, vendorDriver, custom, current, error } = yield* target(
          input.instanceId,
          "observe-install",
        );
        if (current.enableProviderUpdateChecks && managed && !custom) {
          yield* Effect.forkDetach(managed.checkForUpdate);
        }
        if (!managed) {
          if (!vendor) return yield* error("Vendor setup is unavailable on this machine.");
          return vendor.changes(vendorDriver);
        }
        if (!vendor || managed === codex || custom) return managed.changes;
        return Stream.zipLatestWith(
          vendor.changes(vendorDriver),
          managed.changes,
          (script, runtime) => (script.phase === "idle" ? runtime : script),
        );
      }),
    ).pipe(Stream.map(publicState));

  const remove = Effect.fn("ProviderInstallation.remove")(function* (input: ProviderSetupInput) {
    const { managed, driver, entries, error, vendorDriver } = yield* target(
      input.instanceId,
      "remove-install",
    );
    if (!managed)
      return yield* error(
        "Only Tabs-managed downloads can be removed here. Use the vendor’s uninstall steps.",
      );
    if (vendor && managed !== codex && isRunning(yield* vendor.state(vendorDriver))) {
      return yield* error("Wait for the installation to finish before removing the runtime.");
    }
    const protectedPaths = yield* Effect.forEach(Object.values(entries), (entry) => {
      if (!hasBinaryPath(entry.config) || !entry.config.binaryPath.trim()) {
        return Effect.succeed([]);
      }
      const binaryPath = entry.config.binaryPath.trim();
      return resolveInstanceEnvironment(entry.environment).pipe(
        Effect.flatMap(({ environment }) => vendorProviderEnvironment(environment)),
        Effect.flatMap((env) => resolveCommandPath(binaryPath, { env })),
        Effect.map((resolved) => [binaryPath, resolved]),
        Effect.orElseSucceed(() => [binaryPath]),
      );
    });
    yield* managed.remove(protectedPaths.flat()).pipe(Effect.mapError(failure(input.instanceId)));
    for (const instance of yield* instances.listInstances) {
      if (instance.driverKind === driver) yield* providers.refreshInstance(instance.instanceId);
    }
    return publicState(yield* managed.state);
  });

  return { start, cancel, subscribe, remove };
});

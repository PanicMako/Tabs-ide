import {
  DEFAULT_SERVER_SETTINGS,
  ProviderDriverKind,
  ProviderInstanceId,
  type ManagedPolicySummary,
  type ManagedProviderInstance,
  type ManagedProviderLimits,
  type ProviderInstanceConfig,
  type RuntimeMode,
  type ServerSettings,
  type ServerSettingsPatch,
} from "@tabs/contracts";
import { parseCliArgs } from "@tabs/shared/cliArgs";
import { stableStringify } from "@tabs/shared/relaySigning";
import { runtimeModeExceeds } from "@tabs/shared/serverSettings";
import { getAt, setAt } from "./managedSettings.ts";

export function disallowedDriverReason(
  policy: ManagedPolicySummary | undefined,
  driver: string,
): string | undefined {
  const allowed = policy?.limits?.providers?.allowedDrivers;
  if (!policy || allowed === undefined || allowed.some((candidate) => candidate === driver))
    return undefined;
  return `${policy.organization} does not allow the ${driver} provider driver in this environment.`;
}

export function disallowedSelectionReason(
  policy: ManagedPolicySummary | undefined,
  settings: ServerSettings,
  instanceId: ProviderInstanceId,
): string | undefined {
  return disallowedDriverReason(
    policy,
    settings.providerInstances[instanceId]?.driver ?? instanceId,
  );
}

// Legacy configurations carry decoded defaults while explicit instance configurations are sparse.
const legacyDefaults = DEFAULT_SERVER_SETTINGS.providers;
type LegacyDriver = keyof typeof legacyDefaults;
const legacyDrivers = Object.keys(legacyDefaults) as LegacyDriver[];
export const knownProviderDrivers = [...legacyDrivers, "acpRegistry"];

const pinFields = ["binaryPath", "launchArgs"] as const;
const launchFields = [
  ...pinFields,
  "homePath",
  "shadowHomePath",
  "setupMode",
  "serverUrl",
  "deepseekBinaryPath",
] as const;
const codexLaunchOverrideVariable = "T3CODE_CODEX_LAUNCH_ARGS";

export function codexHostEnvironment(
  policy: ManagedPolicySummary | undefined,
  environment: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  if (policy === undefined) return environment;
  return Object.fromEntries(
    Object.entries(environment).filter(
      ([key]) => key.toUpperCase() !== codexLaunchOverrideVariable,
    ),
  );
}

interface DriverRule {
  readonly pin: ManagedProviderInstance | undefined;
  readonly config: Readonly<Record<string, unknown>>;
  readonly hideLaunchOverride: boolean;
}

const configRecord = (config: unknown): Readonly<Record<string, unknown>> =>
  typeof config === "object" && config !== null && !Array.isArray(config)
    ? (config as Record<string, unknown>)
    : {};

const hasExplicitLaunchValue = (value: unknown) =>
  typeof value === "string" && value.trim().length > 0;

const sameValue = (left: unknown, right: unknown) =>
  stableStringify(left) === stableStringify(right);

const sameConfigValue = (left: unknown, right: unknown) =>
  sameValue(left || undefined, right || undefined);

export function makeManagedProviderRules(
  limits: ManagedProviderLimits | undefined,
  ceiling: RuntimeMode | undefined,
  platform: NodeJS.Platform,
) {
  const restricted = runtimeModeExceeds("full-access", ceiling);
  const envKey = (name: string) => (platform === "win32" ? name.toUpperCase() : name);
  const codexOverrideKey = envKey(codexLaunchOverrideVariable);
  const rules = new Map<string, DriverRule>();
  const lockedFields: Record<string, readonly string[]> = {};
  const pins = limits?.instances ?? {};
  for (const driver of Object.keys(pins)) {
    if (!knownProviderDrivers.includes(driver)) {
      return { error: `"${driver}" in instances is not a known provider driver` } as const;
    }
  }

  for (const driver of knownProviderDrivers) {
    const pin = Object.hasOwn(pins, driver) ? pins[ProviderDriverKind.make(driver)] : undefined;
    if (!restricted && pin === undefined) continue;
    const defaults = configRecord(legacyDefaults[driver as LegacyDriver]);
    for (const field of pinFields) {
      // OpenRouter's binaryPath is a legacy field. Its adapter starts DeepSeek.
      if (
        pin?.[field] !== undefined &&
        (!Object.hasOwn(defaults, field) || driver === "openrouter")
      ) {
        return { error: `the ${driver} driver has no supported ${field} setting` } as const;
      }
    }
    if (restricted && driver === "claudeAgent" && pin?.launchArgs !== undefined) {
      const flags = parseCliArgs(pin.launchArgs).flags;
      if (
        Object.hasOwn(flags, "permission-mode") ||
        Object.hasOwn(flags, "dangerously-skip-permissions")
      ) {
        return {
          error: "instances.claudeAgent.launchArgs cannot override the managed runtime mode",
        } as const;
      }
    }
    const names = pin?.environment?.map(({ name }) => envKey(name)) ?? [];
    if (new Set(names).size !== names.length) {
      return { error: `instances.${driver}.environment repeats a variable` } as const;
    }
    const config: Record<string, unknown> = {};
    const ownsPin = pin !== undefined && (restricted || pin.locked);
    if (restricted) {
      for (const field of launchFields) {
        if (Object.hasOwn(defaults, field) || (driver === "codex" && field === "setupMode")) {
          config[field] = defaults[field];
        }
      }
      if (driver === "acpRegistry") {
        config.commandPath = undefined;
        config.commandArgs = undefined;
      }
    }
    if (ownsPin) {
      for (const field of pinFields) {
        if (pin[field] !== undefined) config[field] = pin[field];
      }
      if (driver === "codex") config.setupMode = "existing";
      if (driver === "opencode" || driver === "kilo") config.serverUrl = "";
      if (driver === "codex" && names.includes(envKey("CODEX_HOME"))) {
        config.homePath = "";
        config.shadowHomePath = "";
      }
      if (driver === "claudeAgent" && names.includes(envKey("CLAUDE_CONFIG_DIR"))) {
        config.homePath = "";
      }
    }
    const hideLaunchOverride = driver === "codex" && Object.hasOwn(config, "launchArgs");
    // An override must not take precedence over the policy's own explicit launchArgs.
    if (hideLaunchOverride && names.includes(codexOverrideKey)) {
      return {
        error: `instances.codex.environment cannot set ${codexLaunchOverrideVariable} while launchArgs is managed`,
      } as const;
    }
    rules.set(driver, { pin, config, hideLaunchOverride });
    const fields = [
      ...Object.keys(config).map((field) => `config.${field}`),
      ...(restricted
        ? ["environment"]
        : [
            ...(pin?.locked
              ? (pin.environment ?? []).map(({ name }) => `environment.${name}`)
              : []),
            ...(hideLaunchOverride ? [`environment.${codexOverrideKey}`] : []),
          ]),
    ];
    if (fields.length > 0) lockedFields[driver] = fields;
  }

  const legacyChoices = legacyDrivers.flatMap((driver) => {
    const pin = rules.get(driver)?.pin;
    return pinFields
      .filter((field) => pin?.[field] !== undefined)
      .map((field) => {
        const segments = ["providers", driver, field] as const;
        return {
          path: segments.join("."),
          segments,
          editable: !restricted && pin?.locked === false,
        };
      });
  });
  const storedChoices = (stored: unknown, choices: ReadonlySet<string>) =>
    new Set([
      ...choices,
      ...legacyChoices
        .filter(({ segments }) => hasExplicitLaunchValue(getAt(stored, segments)))
        .map(({ path }) => path),
    ]);
  const recordChoices = (
    patch: ServerSettingsPatch,
    shown: ServerSettings,
    choices: ReadonlySet<string>,
  ) => {
    const next = new Set(choices);
    for (const { path, segments, editable } of legacyChoices) {
      if (!editable) continue;
      const requested = getAt(patch, segments);
      if (requested === undefined || sameConfigValue(requested, getAt(shown, segments))) continue;
      if (hasExplicitLaunchValue(requested)) next.add(path);
      else next.delete(path);
    }
    return next;
  };
  const keepExplicitChoices = (
    sparse: unknown,
    settings: ServerSettings,
    choices: ReadonlySet<string>,
  ) =>
    legacyChoices.reduce(
      (file, { path, segments }) =>
        choices.has(path) ? setAt(file, segments, getAt(settings, segments)) : file,
      sparse,
    );

  function applyConfig(
    value: unknown,
    rule: DriverRule,
    legacy?: { readonly driver: LegacyDriver; readonly choices: ReadonlySet<string> },
  ) {
    const config = { ...configRecord(value) };
    for (const [field, pinned] of Object.entries(rule.config)) {
      if (pinned === undefined) delete config[field];
      else config[field] = pinned;
    }
    if (!restricted && rule.pin?.locked === false) {
      for (const field of pinFields) {
        const fallback = rule.pin[field];
        if (fallback === undefined) continue;
        const current = config[field];
        if (
          !current ||
          (legacy !== undefined &&
            !legacy.choices.has(`providers.${legacy.driver}.${field}`) &&
            current === configRecord(legacyDefaults[legacy.driver])[field])
        ) {
          config[field] = fallback;
        }
      }
    }
    return config;
  }

  function applyEnvironment(instance: ProviderInstanceConfig, rule: DriverRule) {
    const pinned =
      rule.pin?.environment?.map((variable) => ({ ...variable, sensitive: false })) ?? [];
    if (restricted) return pinned;
    const pinnedNames = new Set(pinned.map(({ name }) => envKey(name)));
    const own = (instance.environment ?? []).filter(
      ({ name }) =>
        (!rule.hideLaunchOverride || envKey(name) !== codexOverrideKey) &&
        (!rule.pin?.locked || !pinnedNames.has(envKey(name))),
    );
    const ownNames = new Set(own.map(({ name }) => envKey(name)));
    return [...own, ...pinned.filter(({ name }) => !ownNames.has(envKey(name)))];
  }

  // The caller has already sanitized the two settings shapes for Tabs' runtime ceiling.
  const apply = (settings: ServerSettings, choices: ReadonlySet<string>): ServerSettings => {
    if (rules.size === 0) return settings;
    const providers = { ...settings.providers };
    const instances = { ...settings.providerInstances } as Record<string, ProviderInstanceConfig>;
    for (const [driver, rule] of rules) {
      const legacy = driver as LegacyDriver;
      if (!Object.hasOwn(providers, legacy)) continue;
      // A ceiling disables these drivers. Keep their sanitized views and let the existing
      // runtime guard enforce that boundary, even when a policy also lists pins for them.
      if (restricted && driver !== "codex" && driver !== "claudeAgent") continue;
      const config = applyConfig(providers[legacy], rule, { driver: legacy, choices });
      Object.assign(providers, { [legacy]: config });
      if (
        !Object.hasOwn(instances, driver) &&
        (limits?.allowedDrivers?.some((allowed) => allowed === driver) ?? true) &&
        (rule.pin?.environment?.length ?? 0) > 0
      ) {
        const { enabled: _enabled, ...launchConfig } = config;
        instances[driver] = {
          driver: ProviderDriverKind.make(driver),
          enabled: providers[legacy].enabled,
          config: launchConfig,
          environment: applyEnvironment({ driver: ProviderDriverKind.make(driver) }, rule),
        };
      }
    }
    for (const [id, instance] of Object.entries(settings.providerInstances)) {
      if (restricted && instance.driver !== "codex" && instance.driver !== "claudeAgent") continue;
      const rule = rules.get(instance.driver);
      if (rule === undefined) continue;
      const { environment: _environment, ...rest } = instance;
      const environment = applyEnvironment(instance, rule);
      instances[id] = {
        ...rest,
        ...(instance.config !== undefined && configRecord(instance.config) !== instance.config
          ? {}
          : { config: applyConfig(instance.config, rule) }),
        ...(environment.length === 0 ? {} : { environment }),
      };
    }
    return { ...settings, providers, providerInstances: instances };
  };

  function vetConfig(
    driver: string,
    before: unknown,
    after: unknown,
    effective: unknown,
    path: string,
  ): { readonly config: Readonly<Record<string, unknown>> } | { readonly locked: string } {
    const rule = rules.get(driver);
    const prior = configRecord(before);
    const next = { ...configRecord(after) };
    const shown = configRecord(effective);
    if (rule === undefined) return { config: next };
    const fields = new Set([
      ...Object.keys(rule.config),
      ...pinFields.filter((field) => rule.pin?.[field] !== undefined),
    ]);
    for (const field of fields) {
      const owned = Object.hasOwn(rule.config, field);
      if (
        sameConfigValue(next[field], prior[field]) ||
        sameConfigValue(next[field], shown[field]) ||
        (owned && next[field] === undefined)
      ) {
        if (Object.hasOwn(prior, field)) next[field] = prior[field];
        else delete next[field];
      } else if (owned) {
        return { locked: `${path}.${field}` };
      }
    }
    return { config: next };
  }

  const vetWrite = (
    current: ServerSettings,
    updated: ServerSettings,
    effective: ServerSettings,
  ): { readonly settings: ServerSettings } | { readonly locked: string } => {
    if (rules.size === 0) return { settings: updated };
    const providers = { ...updated.providers };
    for (const driver of legacyDrivers) {
      if (!rules.has(driver) || updated.providers[driver] === current.providers[driver]) continue;
      const result = vetConfig(
        driver,
        current.providers[driver],
        updated.providers[driver],
        effective.providers[driver],
        `providers.${driver}`,
      );
      if ("locked" in result) return result;
      Object.assign(providers, { [driver]: result.config });
    }

    const instances = { ...updated.providerInstances } as Record<string, ProviderInstanceConfig>;
    for (const [id, next] of Object.entries(instances)) {
      const rule = rules.get(next.driver);
      const key = ProviderInstanceId.make(id);
      if (
        rule === undefined ||
        current.providerInstances[key] === next ||
        (next.config !== undefined && configRecord(next.config) !== next.config)
      )
        continue;
      const original = current.providerInstances[key];
      const before = original?.driver === next.driver ? original : undefined;
      const shownEntry = effective.providerInstances[key];
      const shown = shownEntry?.driver === next.driver ? shownEntry : undefined;
      const path = `providerInstances.${id}`;
      // Creating an explicit entry from the default card retains the legacy launch preferences.
      const legacy =
        id === next.driver && Object.hasOwn(legacyDefaults, id) ? (id as LegacyDriver) : undefined;
      const legacyConfig = legacy === undefined ? undefined : current.providers[legacy];
      const result = vetConfig(
        next.driver,
        before?.config ?? legacyConfig,
        next.config,
        shown?.config ??
          (legacy === undefined ? applyConfig(undefined, rule) : effective.providers[legacy]),
        `${path}.config`,
      );
      if ("locked" in result) return result;

      const { environment: _environment, config: _config, ...metadata } = next;
      const pinNames = new Set(rule.pin?.environment?.map(({ name }) => envKey(name)));
      const protectedName = (key: string) =>
        restricted ||
        (rule.pin?.locked === true && pinNames.has(key)) ||
        (rule.hideLaunchOverride && key === codexOverrideKey);
      const sent = next.environment ?? [];
      const prior = before?.environment ?? [];
      const displayed = shown?.environment ?? applyEnvironment({ driver: next.driver }, rule);
      const byName = (variables: typeof sent, key: string) =>
        variables.filter(({ name }) => envKey(name) === key);
      const managedNames = new Set(
        [...sent, ...prior, ...displayed]
          .map(({ name }) => envKey(name))
          .filter((key) => protectedName(key) || pinNames.has(key)),
      );
      const restored = new Map<string, typeof sent>();
      for (const key of managedNames) {
        const input = byName(sent, key);
        const stored = byName(prior, key);
        if (sameValue(input, stored)) continue;
        const expected = byName(displayed, key);
        if (sameValue(input, expected) || (input.length === 0 && protectedName(key))) {
          restored.set(key, stored);
        } else if (protectedName(key)) {
          return { locked: restricted ? `${path}.environment` : `${path}.environment.${key}` };
        }
      }
      const environment = sent.flatMap((variable) => {
        const name = envKey(variable.name);
        if (!restored.has(name)) return [variable];
        const original = restored.get(name) ?? [];
        restored.set(name, []);
        return original;
      });
      environment.push(...Array.from(restored.values()).flat());

      instances[id] = {
        ...metadata,
        ...(Object.keys(result.config).length === 0 && before?.config === undefined
          ? {}
          : { config: result.config }),
        ...(environment.length === 0 ? {} : { environment }),
      };
    }
    return { settings: { ...updated, providers, providerInstances: instances } };
  };
  return {
    apply,
    vetWrite,
    lockedFields,
    storedChoices,
    recordChoices,
    keepExplicitChoices,
  } as const;
}

import { isDeepStrictEqual } from "node:util";
import {
  DEFAULT_SERVER_SETTINGS,
  PROJECT_SCOPED_SERVER_SETTING_KEYS,
  ServerSettings,
  type ManagedPolicySetting,
  type RuntimeMode,
  type ServerSettingsPatch,
} from "@tabs/contracts";
import {
  capRuntimeMode,
  deriveLegacyProjectOverrides,
  runtimeModeExceeds,
} from "@tabs/shared/serverSettings";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";

// These paths have server-authoritative persisted values and no independent precedence
// rules beyond project inheritance and the worktree-cleanup dependency checked below.
const manageablePaths = new Set([
  "defaultRuntimeMode",
  "defaultModelSelection",
  "defaultThreadEnvMode",
  "enableAgentBrowserAccess",
  "enableAgentDeviceAccess",
  "defaultAutoPull",
  "defaultProjectScripts",
  "responseStreamingMode",
  "keepAwakeWhileAgentsWork",
  "continueThreadsAfterServerUpdate",
  "enableProviderUpdateChecks",
  "autoUpdateProviders",
  "workflowsEnabled",
  "workflowSkippedRunsKept",
  "newWorktreesStartFromOrigin",
  "worktreeCleanup",
  "storageCleanup.worktreeAfterDays",
  "storageCleanup.worktreeOnMerge",
  "storageCleanup.worktreeOnDelete",
  "storageCleanup.worktreeUnchanged",
  "storageCleanup.browserArtifactsAfterDays",
  "storageCleanup.logsAfterDays",
]);

const projectKeys: ReadonlySet<string> = new Set(PROJECT_SCOPED_SERVER_SETTING_KEYS);
const legacyProjectKeys = {
  enableAgentBrowserAccess: "projectAgentBrowserAccessOverrides",
  defaultAutoPull: "projectAutoPullOverrides",
  defaultProjectScripts: "projectScriptOverrides",
} as const;
const encodeSettings = Schema.encodeSync(ServerSettings);
const decodeSettings = Schema.decodeUnknownExit(ServerSettings);

export function listManageableSettings() {
  const builtIn = encodeSettings(DEFAULT_SERVER_SETTINGS);
  return Array.from(manageablePaths)
    .sort()
    .map((path) => [path, getAt(builtIn, path.split("."))] as const);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function getAt(tree: unknown, [head, ...tail]: readonly string[]): unknown {
  if (head === undefined) return tree;
  return isRecord(tree) && Object.hasOwn(tree, head) ? getAt(tree[head], tail) : undefined;
}

export function setAt(tree: unknown, [head, ...tail]: readonly string[], value: unknown): unknown {
  if (head === undefined) return value;
  const record = isRecord(tree) ? tree : {};
  return { ...record, [head]: setAt(getAt(record, [head]), tail, value) };
}

/** An object patch can supply a subset of the fields in the full lock value. */
function agreesWithLock(value: unknown, lock: unknown): boolean {
  return isRecord(value) && isRecord(lock)
    ? Object.entries(value).every(
        ([key, child]) => child === undefined || agreesWithLock(child, getAt(lock, [key])),
      )
    : isDeepStrictEqual(value, lock);
}

interface Entry {
  readonly path: string;
  readonly segments: readonly string[];
  readonly value: unknown;
}

export interface ManagedSettings {
  readonly lockedPaths: readonly string[];
  readonly storedChoices: (stored: unknown) => ReadonlySet<string>;
  readonly recordChoices: (
    choices: ReadonlySet<string>,
    patch: ServerSettingsPatch,
  ) => ReadonlySet<string>;
  readonly keepExplicitChoices: (
    sparse: unknown,
    settings: ServerSettings,
    explicit: ReadonlySet<string>,
  ) => unknown;
  readonly effective: (settings: ServerSettings, explicit: ReadonlySet<string>) => ServerSettings;
  readonly vetWrite: (
    before: ServerSettings,
    after: ServerSettings,
    patch: ServerSettingsPatch,
  ) => { readonly settings: ServerSettings } | { readonly locked: string };
}

function buildSettings(
  defaults: readonly Entry[],
  locks: readonly Entry[],
  maxRuntimeMode: RuntimeMode | undefined,
): ManagedSettings {
  const entries = [...defaults, ...locks];
  const projectLocks = locks.filter((entry) => projectKeys.has(entry.path));
  return {
    lockedPaths: locks.map((entry) => entry.path),
    storedChoices: (stored) =>
      new Set(
        entries
          .filter(({ segments }) => getAt(stored, segments) !== undefined)
          .map(({ path }) => path),
      ),
    recordChoices: (choices, patch) =>
      new Set([
        ...choices,
        ...defaults
          .filter(({ segments }) => getAt(patch, segments) !== undefined)
          .map(({ path }) => path),
      ]),
    keepExplicitChoices: (sparse, settings, explicit) =>
      entries.reduce(
        (tree, { path, segments }) =>
          explicit.has(path) ? setAt(tree, segments, getAt(settings, segments)) : tree,
        sparse,
      ),
    effective: (settings, explicit) => {
      let effective: unknown = settings;
      for (const entry of defaults) {
        if (!explicit.has(entry.path)) effective = setAt(effective, entry.segments, entry.value);
      }
      for (const entry of locks) effective = setAt(effective, entry.segments, entry.value);
      const raw = effective as ServerSettings;
      const result =
        maxRuntimeMode === undefined
          ? raw
          : {
              ...raw,
              defaultRuntimeMode: capRuntimeMode(raw.defaultRuntimeMode, maxRuntimeMode),
              projectSettingsOverrides: Object.fromEntries(
                Object.entries(raw.projectSettingsOverrides).map(([id, overrides]) => [
                  id,
                  overrides.defaultRuntimeMode === undefined
                    ? overrides
                    : {
                        ...overrides,
                        defaultRuntimeMode: capRuntimeMode(
                          overrides.defaultRuntimeMode,
                          maxRuntimeMode,
                        ),
                      },
                ]),
              ),
            };
      if (projectLocks.length === 0) return result;

      // Existing project choices stay on disk. Removing them from this view makes every
      // project inherit the enforced environment value, including through legacy aliases.
      const projectSettingsOverrides = Object.fromEntries(
        Object.entries(result.projectSettingsOverrides).flatMap(([id, overrides]) => {
          const unlocked = Object.fromEntries(
            Object.entries(overrides).filter(
              ([key]) => !projectLocks.some((entry) => entry.path === key),
            ),
          );
          return Object.keys(unlocked).length === 0 ? [] : [[id, unlocked]];
        }),
      );
      return {
        ...result,
        projectSettingsOverrides,
        ...deriveLegacyProjectOverrides({ projectSettingsOverrides }),
      };
    },
    vetWrite: (before, after, patch) => {
      let retained: unknown = after;
      for (const { path, segments, value } of locks) {
        const requested = getAt(patch, segments);
        const previous = getAt(before, segments);
        const next = getAt(after, segments);
        if (
          (requested !== undefined && !agreesWithLock(requested, value)) ||
          (!isDeepStrictEqual(previous, next) && !isDeepStrictEqual(next, value))
        ) {
          return { locked: path };
        }
        if (!isDeepStrictEqual(previous, next)) retained = setAt(retained, segments, previous);
      }

      const ids = new Set([
        ...Object.keys(before.projectSettingsOverrides),
        ...Object.keys(after.projectSettingsOverrides),
        ...Object.keys(patch.projectSettingsOverrides ?? {}),
        ...Object.values(legacyProjectKeys).flatMap((key) => Object.keys(patch[key] ?? {})),
      ]);
      for (const { path, value } of projectLocks) {
        const alias = legacyProjectKeys[path as keyof typeof legacyProjectKeys];
        for (const id of ids) {
          const target = ["projectSettingsOverrides", id, path];
          const requested = getAt(patch, target);
          const legacy = alias === undefined ? undefined : getAt(patch, [alias, id]);
          const previous = getAt(before, target);
          const next = getAt(after, target);
          if (
            (requested !== undefined && !isDeepStrictEqual(requested, value)) ||
            (legacy !== undefined && legacy !== null && !isDeepStrictEqual(legacy, value)) ||
            (next !== undefined &&
              !isDeepStrictEqual(next, previous) &&
              !isDeepStrictEqual(next, value))
          ) {
            return { locked: path };
          }
          if (isDeepStrictEqual(next, previous)) continue;
          if (previous !== undefined) {
            retained = setAt(retained, target, previous);
          } else {
            const overrides = getAt(retained, target.slice(0, -1));
            if (isRecord(overrides)) {
              const { [path]: _removed, ...remaining } = overrides;
              retained = setAt(retained, target.slice(0, -1), remaining);
              if (Object.keys(remaining).length === 0) {
                const projects = getAt(retained, ["projectSettingsOverrides"]);
                if (isRecord(projects)) {
                  const { [id]: _removedProject, ...remainingProjects } = projects;
                  retained = setAt(retained, ["projectSettingsOverrides"], remainingProjects);
                }
              }
            }
          }
        }
      }
      return { settings: retained as ServerSettings };
    },
  };
}

const noChoices: ReadonlySet<string> = new Set();
export const unmanagedSettings: ManagedSettings = {
  lockedPaths: [],
  storedChoices: () => noChoices,
  recordChoices: (choices) => choices,
  keepExplicitChoices: (sparse) => sparse,
  effective: (settings) => settings,
  vetWrite: (_before, settings) => ({ settings }),
};

export function compileSettings(
  document: Readonly<Record<string, ManagedPolicySetting>>,
  maxRuntimeMode?: RuntimeMode,
) {
  if (Object.keys(document).length === 0 && maxRuntimeMode === undefined)
    return { settings: unmanagedSettings } as const;
  const defaults: Entry[] = [];
  const locks: Entry[] = [];
  const builtIn = encodeSettings(DEFAULT_SERVER_SETTINGS);
  for (const [path, setting] of Object.entries(document)) {
    if (!manageablePaths.has(path)) {
      return { error: `"${path}" is not a setting this build can manage` } as const;
    }
    if (
      setting.locked &&
      path.startsWith("storageCleanup.worktree") &&
      document.worktreeCleanup?.locked !== true
    ) {
      return { error: `"${path}" also requires locking "worktreeCleanup"` } as const;
    }
    const segments = path.split(".");
    const decoded = decodeSettings(setAt(builtIn, segments, setting.value));
    if (
      Exit.isFailure(decoded) ||
      !isDeepStrictEqual(getAt(encodeSettings(decoded.value), segments), setting.value)
    ) {
      return { error: `"${path}" has an invalid value` } as const;
    }
    if (
      path === "defaultRuntimeMode" &&
      runtimeModeExceeds(decoded.value.defaultRuntimeMode, maxRuntimeMode)
    ) {
      return { error: '"defaultRuntimeMode" is above "limits.maxRuntimeMode"' } as const;
    }
    (setting.locked ? locks : defaults).push({
      path,
      segments,
      value: getAt(decoded.value, segments),
    });
  }
  return { settings: buildSettings(defaults, locks, maxRuntimeMode) } as const;
}

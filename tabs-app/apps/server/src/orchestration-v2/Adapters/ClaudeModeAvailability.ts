// Permission discovery adapted from T3 Code, copyright (c) 2026 T3 Tools Inc. (MIT).
import { loadClaudeAgentSdk, type ClaudeAgentSdkModule } from "../../provider/claudeAgentSdk.ts";
import type {
  ClaudeSettings,
  ProviderRuntimeModeLimit,
  ProviderRuntimeModeLimitReason,
} from "@tabs/contracts";
import { parseCliArgs } from "@tabs/shared/cliArgs";
import { fromLenientJson } from "@tabs/shared/schemaJson";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { expandHomePath } from "../../pathExpansion.ts";

const lock = Schema.optionalKey(Schema.Literals(["disable", false]));
const settingsSchema = Schema.StructWithRest(
  Schema.Struct({
    disableAutoMode: lock,
    permissions: Schema.optionalKey(
      Schema.StructWithRest(
        Schema.Struct({ disableAutoMode: lock, disableBypassPermissionsMode: lock }),
        [Schema.Record(Schema.String, Schema.Unknown)],
      ),
    ),
  }),
  [Schema.Record(Schema.String, Schema.Unknown)],
);
type Restrictions = typeof settingsSchema.Type;
const decode = Schema.decodeUnknownEffect(fromLenientJson(settingsSchema));

// Keep other policy fields, including managedSourcesBehavior, intact. The SDK
// accepts "disable" but a number of cached settings files also write false.
function sdkPolicy(source: Restrictions) {
  const { disableAutoMode, permissions, ...other } = source;
  const {
    disableAutoMode: nested,
    disableBypassPermissionsMode: bypass,
    ...rest
  } = permissions ?? {};
  return {
    ...other,
    ...(disableAutoMode === "disable" ? { disableAutoMode } : {}),
    ...(permissions
      ? {
          permissions: {
            ...rest,
            ...(nested === "disable" ? { disableAutoMode: nested } : {}),
            ...(bypass === "disable" ? { disableBypassPermissionsMode: bypass } : {}),
          },
        }
      : {}),
  };
}

type Mode = "auto" | "full-access";
function disabled(settings: Restrictions, mode: Mode) {
  return mode === "auto"
    ? settings.disableAutoMode === "disable" || settings.permissions?.disableAutoMode === "disable"
    : settings.permissions?.disableBypassPermissionsMode === "disable";
}

interface ClaudeLimitSource {
  readonly settings: Pick<ClaudeSettings, "launchArgs" | "homePath">;
  readonly homePath: string;
  readonly environment: NodeJS.ProcessEnv;
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly resolve?: ClaudeAgentSdkModule["resolveSettings"];
}

const modes = ["auto", "full-access"] as const;
const priority: ReadonlyArray<ProviderRuntimeModeLimitReason> = [
  "managed-settings",
  "user-settings",
  "project-settings",
  "settings",
];

/** Never probe an account by spawning its CLI. A custom home must not pick up the host's user file. */
export function makeClaudeModeLimitsReader(source: ClaudeLimitSource) {
  const { fileSystem, path, homePath, settings, environment } = source;
  const custom = !!(settings.homePath.trim() || environment.CLAUDE_CONFIG_DIR?.trim());
  const read = (file: string) => fileSystem.readFileString(file).pipe(Effect.flatMap(decode));
  const readOptional = (name: string) =>
    read(path.join(homePath, name)).pipe(
      Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed({} as Restrictions)),
    );
  const launch = parseCliArgs(settings.launchArgs).flags.settings;
  return (cwd: string | null): Effect.Effect<ReadonlyArray<ProviderRuntimeModeLimit>> =>
    Effect.gen(function* () {
      const remote = yield* readOptional("remote-settings.json");
      const home = custom ? yield* readOptional("settings.json") : {};
      const inline = launch?.trim() ?? "";
      const flags =
        launch === undefined
          ? {}
          : !inline || inline.startsWith("{")
            ? yield* decode(inline)
            : yield* read(path.resolve(cwd ?? ".", expandHomePath(inline)));
      const resolved = yield* Effect.tryPromise(async () =>
        (source.resolve ?? (await loadClaudeAgentSdk()).resolveSettings)({
          ...(cwd ? { cwd } : {}),
          settingSources: custom ? ["project", "local"] : ["user", "project", "local"],
          serverManagedSettings: sdkPolicy(remote),
        }),
      );
      const limits: ProviderRuntimeModeLimit[] = [];
      for (const mode of modes) {
        const reasons = new Set<ProviderRuntimeModeLimitReason>();
        if (disabled(remote, mode)) reasons.add("managed-settings");
        if (disabled(home, mode) || disabled(flags, mode)) reasons.add("user-settings");
        // Only attribute a setting in the SDK cascade if it actually took effect.
        if (disabled(resolved.effective, mode)) {
          reasons.add("settings");
          for (const entry of resolved.sources) {
            if (!disabled(entry.settings, mode)) continue;
            reasons.add(
              entry.source === "managed"
                ? "managed-settings"
                : entry.source === "user"
                  ? "user-settings"
                  : entry.source === "project" || entry.source === "local"
                    ? "project-settings"
                    : "settings",
            );
          }
        }
        const reason = priority.find((candidate) => reasons.has(candidate));
        if (reason) limits.push({ mode, reason });
      }
      return limits;
    }).pipe(
      // A malformed or unreadable policy is never permission to bypass review.
      // Don't surface the parser error, which could contain credentials.
      Effect.orElseSucceed(() => modes.map((mode) => ({ mode, reason: "settings" as const }))),
    );
}

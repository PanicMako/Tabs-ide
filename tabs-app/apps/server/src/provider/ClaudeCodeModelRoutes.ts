// Adapted from T3 Code, copyright (c) 2026 T3 Tools Inc. (MIT).
// @effect-diagnostics nodeBuiltinImport:off
import { createHash } from "node:crypto";
import type { ModelInfo } from "@anthropic-ai/claude-agent-sdk";
import { fromLenientJson } from "@tabs/shared/schemaJson";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";

import { loadClaudeAgentSdk, type ClaudeAgentSdkModule } from "./claudeAgentSdk.ts";
import { type ClaudeModelCatalog, withClaudeCodeModelRoutes } from "./ClaudeModelCatalog.ts";

const readSettings = Schema.decodeUnknownEffect(
  fromLenientJson(
    Schema.Struct({
      availableModels: Schema.optionalKey(Schema.Array(Schema.String)),
      modelOverrides: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
      env: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
    }),
  ),
);

interface ModelSettings {
  readonly availableModels?: ReadonlyArray<string>;
  readonly modelOverrides?: Readonly<Record<string, string>>;
  readonly env?: Readonly<Record<string, string>>;
}

// Compare backend, region and family overrides without retaining or logging raw environment values.
function fingerprint(settings: ModelSettings) {
  const ordered = (record?: Readonly<Record<string, string | undefined>>) =>
    Object.entries(record ?? {}).toSorted(([a], [b]) => a.localeCompare(b));
  return createHash("sha256")
    .update(
      JSON.stringify([
        settings.availableModels ?? null,
        ordered(settings.modelOverrides),
        ordered(settings.env).filter(([key]) =>
          /^(?:ANTHROPIC_|CLAUDE_CODE_USE_|AWS_|CLOUD_ML_|VERTEX_)/.test(key),
        ),
      ]),
    )
    .digest("hex");
}

const emptyKey = fingerprint({});

export function isCustomClaudeEndpoint(value: string | undefined): boolean {
  const url = URL.parse(value?.trim() ?? "");
  return (
    url !== null &&
    (url.protocol === "https:" || url.protocol === "http:") &&
    url.hostname !== "" &&
    url.hostname.toLowerCase().replace(/\.$/, "") !== "api.anthropic.com"
  );
}

export function makeClaudeRouteSettingsReader(input: {
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly homePath: string;
  readonly environment: NodeJS.ProcessEnv;
  readonly resolve?: ClaudeAgentSdkModule["resolveSettings"];
}) {
  const { fileSystem, path } = input;
  const read = (file: string) =>
    fileSystem.readFileString(file).pipe(
      Effect.flatMap(readSettings),
      Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed({} as ModelSettings)),
    );
  // Claude Code can take settings.local.json from the main checkout instead of
  // the SDK's cwd. An ambiguous local override must not inherit a probe route.
  const localRoot = Effect.fnUntraced(function* (cwd: string) {
    for (let dir = path.resolve(cwd); ; dir = path.dirname(dir)) {
      const git = path.join(dir, ".git");
      if (yield* fileSystem.exists(git)) {
        if ((yield* fileSystem.stat(git)).type !== "File") return dir;
        const pointer = yield* fileSystem.readFileString(git);
        const gitDir = /^gitdir:\s*(.+)$/m.exec(pointer)?.[1]?.trim();
        if (!gitDir) return undefined;
        const resolved = path.resolve(dir, gitDir);
        const common = yield* fileSystem.readFileString(path.join(resolved, "commondir"));
        const absolute = path.resolve(resolved, common.trim());
        return path.basename(absolute) === ".git" ? path.dirname(absolute) : dir;
      }
      if (path.dirname(dir) === dir) return cwd;
    }
  });
  return (cwd: string | null) =>
    Effect.gen(function* () {
      // Read this account's directory explicitly. The SDK's "user" source
      // belongs to the server process, which can be a different account.
      const home = yield* read(path.join(input.homePath, "settings.json"));
      const remote = yield* read(path.join(input.homePath, "remote-settings.json"));
      const resolve =
        input.resolve ?? (yield* Effect.tryPromise(loadClaudeAgentSdk)).resolveSettings;
      const { effective } = yield* Effect.tryPromise(() =>
        resolve({
          ...(cwd === null ? {} : { cwd }),
          settingSources: ["project", "local"],
        }),
      );
      const root = cwd === null ? null : yield* localRoot(cwd);
      if (root === undefined) return undefined;
      if (
        root !== null &&
        root !== cwd &&
        fingerprint(yield* read(path.join(root, ".claude", "settings.local.json"))) !== emptyKey
      )
        return undefined;
      const base = (
        remote.env?.ANTHROPIC_BASE_URL ??
        effective.env?.ANTHROPIC_BASE_URL ??
        home.env?.ANTHROPIC_BASE_URL ??
        input.environment.ANTHROPIC_BASE_URL
      )?.trim();
      return {
        key: [home, remote, effective].map(fingerprint).join("."),
        customEndpoint: isCustomClaudeEndpoint(base),
        // Keep raw project and account values private. An override may point at another pool.
        usesInstanceEndpoint:
          !!base &&
          base === input.environment.ANTHROPIC_BASE_URL?.trim() &&
          ![remote.env, effective.env, home.env, input.environment].some((env) =>
            Object.entries(env ?? {}).some(
              ([name, value]) =>
                /^CLAUDE_CODE_USE_(?:BEDROCK|VERTEX|FOUNDRY)$/.test(name) &&
                /^(?:1|true)$/i.test(value ?? ""),
            ),
          ),
      };
    }).pipe(Effect.orElseSucceed(() => undefined));
}

type Report = ReadonlyArray<Pick<ModelInfo, "value" | "resolvedModel">>;

export type ClaudeCatalogRoute = (
  catalog: ClaudeModelCatalog,
  cwd: string | null,
) => Effect.Effect<ClaudeModelCatalog>;

/** Isolated per provider instance. Only successful probes replace the last report. */
export const makeClaudeCodeModelRoutes = Effect.fn("makeClaudeCodeModelRoutes")(function* (
  settingsKey: (cwd: string | null) => Effect.Effect<string | undefined>,
  probeCwd: string,
) {
  const first = yield* Deferred.make<void>();
  const current = yield* Ref.make<{ readonly key: string | undefined; readonly models: Report }>({
    key: undefined,
    models: [],
  });
  const settle = Deferred.succeed(first, undefined).pipe(Effect.asVoid);
  return {
    record: Effect.fn("ClaudeCodeModelRoutes.record")(function* (
      models: Report,
      initialKey: string | undefined,
    ) {
      // Account or project settings may change while the CLI starts.
      const key =
        initialKey !== undefined && (yield* settingsKey(probeCwd)) === initialKey
          ? initialKey
          : undefined;
      yield* Ref.set(current, { models, key });
    }),
    settle,
    route: Effect.fn("ClaudeCodeModelRoutes.route")(function* (
      base: ClaudeModelCatalog,
      cwd: string | null,
    ) {
      // A disabled, failed or stalled first check must not block all later sends.
      yield* Deferred.await(first).pipe(Effect.timeoutOption("45 seconds"), Effect.andThen(settle));
      const { key, models } = yield* Ref.get(current);
      if (key === undefined) return base;
      const routed = withClaudeCodeModelRoutes(base, models);
      return routed !== base && (yield* settingsKey(cwd)) === key ? routed : base;
    }),
  };
});

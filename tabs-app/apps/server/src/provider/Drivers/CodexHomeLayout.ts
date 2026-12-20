// Shadow home and launch handling adapted under MIT. Copyright (c) 2026 T3 Tools Inc.
// @effect-diagnostics nodeBuiltinImport:off - the Effect filesystem does not expose Windows junctions.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import { isHostWindows } from "@tabs/shared/hostProcess";

import { ProviderDriverKind, type CodexSettings } from "@tabs/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as PlatformError from "effect/PlatformError";

import { expandHomePath } from "../../pathExpansion.ts";

export interface CodexHomeLayout {
  readonly mode: "direct" | "authOverlay";
  readonly sharedHomePath: string;
  readonly effectiveHomePath: string | undefined;
  readonly continuationKey: string;
}

const KNOWN_SHARED_DIRECTORIES = [
  "sessions",
  "archived_sessions",
  "sqlite",
  "shell_snapshots",
  "worktrees",
  "skills",
  "plugins",
  "cache",
  "logs",
  "mcp-oauth-locks",
  "thread-writer-locks",
] as const;

// The CLI partitions catalogs by originator. Never link a private cache or its login lock.
// Opening SQLite via a second pathname can produce separate WALs for the same database.
const PRIVATE_ENTRY = /^(?:auth\.json(?:\..+)?|auth\.lock|models_cache(?:\..+)?\.json)$/i;
const SQLITE_ENTRY = /\.sqlite(?:-wal|-shm|-journal)?$/i;
const RUNTIME_LOCK_DIRS = new Set(["mcp-oauth-locks", "thread-writer-locks"]);
const REQUIRED_SHARED: ReadonlySet<string> = new Set(KNOWN_SHARED_DIRECTORIES);
const SHADOW_LOCAL_ENTRY_NAMES = new Set(["log", "memories", "tmp", ".DS_Store"]);

function resolveHomePath(path: Path.Path, value: string | undefined): string {
  const expanded =
    value && value.trim().length > 0
      ? expandHomePath(value)
      : path.join(NodeOS.homedir(), ".codex");
  return path.resolve(expanded);
}

export const resolveCodexHomeLayout = Effect.fn("resolveCodexHomeLayout")(function* (
  config: CodexSettings,
  environment?: NodeJS.ProcessEnv,
): Effect.fn.Return<CodexHomeLayout, never, Path.Path> {
  const path = yield* Path.Path;
  const explicit = config.homePath.trim();
  // Whitespace-only is unset. A trailing space in an environment path can be a different home.
  const homePath =
    explicit || (environment?.CODEX_HOME?.trim() ? environment.CODEX_HOME : undefined);
  const sharedHomePath = resolveHomePath(path, homePath);
  const shadowHomePath = config.shadowHomePath.trim();
  if (shadowHomePath.length === 0) {
    return {
      mode: "direct",
      sharedHomePath,
      effectiveHomePath: homePath ? sharedHomePath : undefined,
      continuationKey: `codex:home:${sharedHomePath}`,
    };
  }

  const effectiveHomePath = path.resolve(expandHomePath(shadowHomePath));
  return {
    mode: "authOverlay",
    sharedHomePath,
    effectiveHomePath,
    continuationKey: `codex:home:${sharedHomePath}`,
  };
});

export function withCodexSqliteHome(
  layout: CodexHomeLayout,
  environment: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  if (layout.mode !== "authOverlay" || environment.CODEX_SQLITE_HOME?.trim()) return environment;
  return { ...environment, CODEX_SQLITE_HOME: layout.sharedHomePath };
}

/** A bundled marketplace must be underneath the effective home, including through its .tmp link. */
export function codexHomeLaunchArgs(path: Path.Path, layout: CodexHomeLayout, launchArgs: string) {
  if (layout.mode !== "authOverlay" || !layout.effectiveHomePath) return launchArgs;
  const source = path.join(
    layout.effectiveHomePath,
    ".tmp",
    "bundled-marketplaces",
    "openai-bundled",
  );
  const setting = "marketplaces.openai-bundled.source=" + JSON.stringify(source);
  // Quote for the CLI tokenizer. An explicit user setting comes last and wins.
  return ["-c", JSON.stringify(setting), launchArgs].filter(Boolean).join(" ");
}

export class CodexShadowHomeError extends Schema.TaggedError<CodexShadowHomeError>()(
  "CodexShadowHomeError",
  {
    detail: Schema.String,
    operation: Schema.optional(Schema.String),
    path: Schema.optional(Schema.String),
    entryName: Schema.optional(Schema.String),
    cause: Schema.optional(Schema.Unknown),
  },
) {
  override get message(): string {
    return this.detail;
  }
}
const isCodexShadowHomeError = Schema.is(CodexShadowHomeError);

type LinkState =
  | {
      readonly _tag: "Missing";
    }
  | {
      readonly _tag: "NotSymlink";
    }
  | {
      readonly _tag: "Symlink";
      readonly target: string;
    };

function toShadowHomeError(cause: unknown): CodexShadowHomeError {
  if (isCodexShadowHomeError(cause)) return cause;
  if (cause instanceof PlatformError.PlatformError) {
    const reason = cause.reason;
    const path =
      "pathOrDescriptor" in reason && typeof reason.pathOrDescriptor === "string"
        ? reason.pathOrDescriptor
        : undefined;
    return new CodexShadowHomeError({
      detail:
        "Could not prepare the Codex account folder during " +
        reason.method +
        (path ? " at '" + path + "'" : "") +
        ".",
      operation: reason.method,
      path,
      cause,
    });
  }
  return new CodexShadowHomeError({ detail: "Could not prepare the Codex account folder.", cause });
}

function normalizeShadowHomeError<A, E, R>(
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, CodexShadowHomeError, R> {
  return effect.pipe(Effect.mapError(toShadowHomeError));
}

function isNotSymlinkError(error: PlatformError.PlatformError): boolean {
  const cause = error.reason.cause;
  return (
    error.reason._tag === "Unknown" &&
    typeof cause === "object" &&
    cause !== null &&
    "code" in cause &&
    cause.code === "EINVAL"
  );
}

const readLinkState = Effect.fn("CodexHomeLayout.readLinkState")(function* (
  fileSystem: FileSystem.FileSystem,
  linkPath: string,
): Effect.fn.Return<LinkState, CodexShadowHomeError> {
  return yield* fileSystem.readLink(linkPath).pipe(
    Effect.map((target): LinkState => ({ _tag: "Symlink", target })),
    Effect.catch((error) => {
      if (error.reason._tag === "NotFound") {
        return Effect.succeed<LinkState>({ _tag: "Missing" });
      }
      if (isNotSymlinkError(error)) {
        return Effect.succeed<LinkState>({ _tag: "NotSymlink" });
      }
      return Effect.fail(toShadowHomeError(error));
    }),
  );
});

const removePrivateSymlink = Effect.fn("CodexHomeLayout.removePrivateSymlink")(function* (input: {
  readonly fileSystem: FileSystem.FileSystem;
  readonly shadowPath: string;
  readonly entryName: string;
}): Effect.fn.Return<void, CodexShadowHomeError, Path.Path> {
  const path = yield* Path.Path;
  const privatePath = path.join(input.shadowPath, input.entryName);
  const state = yield* readLinkState(input.fileSystem, privatePath);
  if (state._tag === "Symlink") {
    yield* normalizeShadowHomeError(input.fileSystem.remove(privatePath));
  }
});

const ensureSymlink = Effect.fn("CodexHomeLayout.ensureSymlink")(function* (input: {
  readonly fileSystem: FileSystem.FileSystem;
  readonly shadowPath: string;
  readonly sharedPath: string;
  readonly entryName: string;
  readonly windows: boolean;
}): Effect.fn.Return<void, CodexShadowHomeError, Path.Path> {
  const path = yield* Path.Path;
  const { fileSystem, entryName, windows } = input;
  const target = path.join(input.sharedPath, entryName);
  const link = path.join(input.shadowPath, entryName);
  const state = yield* readLinkState(fileSystem, link);
  const required = REQUIRED_SHARED.has(entryName);
  const conflict = () =>
    new CodexShadowHomeError({
      operation: "link",
      path: link,
      entryName,
      detail:
        "Cannot create Codex account entry because '" +
        link +
        "' already exists and is not a symlink.",
    });
  if (state._tag === "NotSymlink") {
    if (RUNTIME_LOCK_DIRS.has(entryName)) {
      const names = yield* normalizeShadowHomeError(fileSystem.readDirectory(link));
      // Do not remove a writer's live lock, OAuth credentials or unknown files. Try on a later start.
      if (names.some((name) => name !== ".coordination.lock")) {
        yield* Effect.logWarning("Keeping active local Codex locks until the next account start.", {
          entryName,
        });
        return;
      }
      if (names.length) {
        const marker = path.join(link, ".coordination.lock");
        if ((yield* normalizeShadowHomeError(fileSystem.stat(marker))).size > 0) return;
        yield* normalizeShadowHomeError(fileSystem.remove(marker));
      }
      // Only remove an empty directory. A concurrent writer must win this race.
      yield* Effect.tryPromise({
        try: () => NodeFSP.rmdir(link),
        catch: (cause) =>
          new CodexShadowHomeError({
            detail: "The Codex lock folder is still in use.",
            operation: "rmdir",
            path: link,
            entryName,
            cause,
          }),
      });
    } else if (entryName === ".sqlite-maintenance.lock") {
      const info = yield* normalizeShadowHomeError(fileSystem.stat(link));
      if (info.type !== "File" || info.size > 0) return yield* conflict();
      yield* normalizeShadowHomeError(fileSystem.remove(link));
    } else if (windows && !required) {
      return;
    } else return yield* conflict();
  }
  if (state._tag === "Symlink") {
    if (path.resolve(path.dirname(link), state.target) === target) return;
    yield* normalizeShadowHomeError(fileSystem.remove(link));
  }
  const linked = yield* fileSystem.symlink(target, link).pipe(Effect.result);
  if (linked._tag === "Success") return;
  // Concurrent materialization may have completed this link first.
  const existing = yield* readLinkState(fileSystem, link);
  if (existing._tag === "Symlink" && path.resolve(path.dirname(link), existing.target) === target)
    return;
  const failed = new CodexShadowHomeError({
    operation: "symlink",
    path: link,
    entryName,
    detail: "Could not link the Codex account entry '" + entryName + "'.",
    cause: linked.failure,
  });
  if (!windows) return yield* failed;
  // Windows can link directories without Developer Mode. Files stay account-local if that fails.
  const directory = yield* fileSystem.stat(target).pipe(
    Effect.map((info) => info.type === "Directory"),
    Effect.orElseSucceed(() => false),
  );
  if (directory) {
    const junction = yield* Effect.tryPromise({
      try: () => NodeFSP.symlink(target, link, "junction"),
      catch: () => failed,
    }).pipe(Effect.result);
    if (junction._tag === "Success") return;
  }
  if (required) return yield* failed;
});

const ensureShadowAuthIsPrivate = Effect.fn("CodexHomeLayout.ensureShadowAuthIsPrivate")(function* (
  fileSystem: FileSystem.FileSystem,
  shadowPath: string,
): Effect.fn.Return<void, CodexShadowHomeError, Path.Path> {
  const path = yield* Path.Path;
  const authPath = path.join(shadowPath, "auth.json");
  const state = yield* readLinkState(fileSystem, authPath);
  if (state._tag === "NotSymlink") {
    const info = yield* normalizeShadowHomeError(fileSystem.stat(authPath));
    if (info.type !== "File" || Option.getOrElse(info.nlink, () => 1) > 1) {
      return yield* new CodexShadowHomeError({
        operation: "stat",
        path: authPath,
        entryName: "auth.json",
        detail: "Codex account credentials must be stored in an independent file.",
      });
    }
  }
  if (state._tag === "Symlink") {
    return yield* new CodexShadowHomeError({
      operation: "readLink",
      path: authPath,
      entryName: "auth.json",
      detail: `Codex shadow auth file '${authPath}' must be a real file, not a symlink.`,
    });
  }
});

export const materializeCodexShadowHome = Effect.fn("materializeCodexShadowHome")(function* (
  layout: CodexHomeLayout,
) {
  if (layout.mode !== "authOverlay") return;
  const effectiveHomePath = layout.effectiveHomePath;
  if (!effectiveHomePath) return;
  if (layout.sharedHomePath === effectiveHomePath) {
    return yield* new CodexShadowHomeError({
      operation: "resolve",
      path: effectiveHomePath,
      detail: "Codex shadow home path must be different from the shared home path.",
    });
  }

  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  yield* normalizeShadowHomeError(
    Effect.all(
      [
        fileSystem.makeDirectory(layout.sharedHomePath, { recursive: true }),
        fileSystem.makeDirectory(effectiveHomePath, { recursive: true }),
      ],
      { concurrency: "unbounded" },
    ),
  );

  const [sharedRoot, shadowRoot] = yield* normalizeShadowHomeError(
    Effect.all([
      fileSystem.realPath(layout.sharedHomePath),
      fileSystem.realPath(effectiveHomePath),
    ]),
  );
  if (sharedRoot === shadowRoot)
    return yield* new CodexShadowHomeError({
      detail: "The Codex account folder resolves to the shared home. Choose a separate folder.",
      operation: "realPath",
      path: effectiveHomePath,
    });
  yield* ensureShadowAuthIsPrivate(fileSystem, effectiveHomePath);
  yield* normalizeShadowHomeError(
    Effect.forEach(
      KNOWN_SHARED_DIRECTORIES,
      (directory) =>
        fileSystem.makeDirectory(path.join(layout.sharedHomePath, directory), { recursive: true }),
      { discard: true, concurrency: "unbounded" },
    ),
  );
  const [sharedEntryNames, shadowEntryNames] = yield* normalizeShadowHomeError(
    Effect.all([
      fileSystem.readDirectory(layout.sharedHomePath),
      fileSystem.readDirectory(effectiveHomePath),
    ]),
  );
  // Also migrate obsolete and dangling links when the shared file has already disappeared.
  for (const entryName of shadowEntryNames) {
    if (
      entryName.toLowerCase() !== "auth.json" &&
      (PRIVATE_ENTRY.test(entryName) || SQLITE_ENTRY.test(entryName) || entryName === ".DS_Store")
    ) {
      yield* removePrivateSymlink({ fileSystem, shadowPath: effectiveHomePath, entryName });
    }
  }
  const windows = yield* isHostWindows;
  const entries = new Set<string>([...KNOWN_SHARED_DIRECTORIES, ...sharedEntryNames]);
  for (const entryName of entries) {
    if (
      PRIVATE_ENTRY.test(entryName) ||
      SQLITE_ENTRY.test(entryName) ||
      SHADOW_LOCAL_ENTRY_NAMES.has(entryName)
    )
      continue;
    // An account directory nested under its shared home must never point back to itself.
    const candidate = path.join(sharedRoot, entryName);
    if (shadowRoot === candidate || shadowRoot.startsWith(candidate + path.sep)) continue;
    yield* ensureSymlink({
      fileSystem,
      shadowPath: effectiveHomePath,
      sharedPath: layout.sharedHomePath,
      entryName,
      windows,
    });
  }
});

export function codexContinuationIdentity(layout: CodexHomeLayout) {
  return {
    driverKind: "codex" as ProviderDriverKind,
    continuationKey: layout.continuationKey,
  };
}

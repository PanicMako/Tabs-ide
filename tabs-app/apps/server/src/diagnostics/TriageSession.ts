// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { ServerPrepareTriageError, type ServerTraceDiagnosticsResult } from "@tabs/contracts";
import { HostProcessArchitecture, HostProcessPlatform } from "@tabs/shared/hostProcess";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Scope from "effect/Scope";

import packageJson from "../../package.json" with { type: "json" };
import {
  buildTriageContext,
  buildTriageSeedPrompt,
  TABS_REPOSITORY_URL,
  type TriageRevisionMetadata,
  type TriageSourceClone,
  type TriageSourceResolution,
} from "../cli/triagePrompt.ts";
import { BOOT_SERVICE_LOG_FILE } from "../cloud/bootService.ts";
import * as ServerConfig from "../config.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import { formatRedactedDiagnostics, redactSupportBundleText } from "./SupportBundle.ts";
import { readTraceDiagnostics, TraceDiagnostics } from "./TraceDiagnostics.ts";

export { TABS_REPOSITORY_URL } from "../cli/triagePrompt.ts";

// No tty: a credential prompt would hang until the timeout, so git must fail
// instead. An empty GIT_ASKPASS also skips core.askPass and SSH_ASKPASS helpers.
const GIT_ENV = {
  GIT_TERMINAL_PROMPT: "0",
  GIT_ASKPASS: "",
  // English messages without overriding LC_CTYPE, which a global post-checkout hook inherits.
  LANGUAGE: "C",
} satisfies NodeJS.ProcessEnv;

const DEFAULT_RESOLVE_TIMEOUT_MS = 5_000;
const DEFAULT_CLONE_TIMEOUT_MS = 600_000;
const CHECK_SOURCE_TIMEOUT_MS = 10_000;
const MAX_PROGRESS_DETAIL_CHARS = 200;
const COMMIT_SHA_PATTERN = /^[0-9a-f]{7,40}$/i;
const FULL_COMMIT_SHA_PATTERN = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;

function isFullCommitSha(value: string): boolean {
  return FULL_COMMIT_SHA_PATTERN.test(value);
}

function normalizeFullCommitSha(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return FULL_COMMIT_SHA_PATTERN.test(trimmed) ? trimmed.toLowerCase() : undefined;
}

function hardenedCloneGitArgs(
  platform: NodeJS.Platform,
  args: ReadonlyArray<string>,
): ReadonlyArray<string> {
  const nullHooksPath = platform === "win32" ? "NUL" : "/dev/null";
  return ["-c", "core.fsmonitor=false", "-c", `core.hooksPath=${nullHooksPath}`, ...args];
}

export type TriageSourceClonePhase =
  | "resolving"
  | "initializing"
  | "fetching"
  | "checking-out"
  | "finalizing"
  | "cloned"
  | "failed";

export interface TriageSourceProgress {
  readonly commit: string;
  readonly ref: string;
  readonly directory: string;
  readonly phase: TriageSourceClonePhase;
  readonly startedAtMs: number;
  readonly updatedAtMs: number;
  readonly detail?: string | undefined;
}

export interface PickedTriageSourceRef {
  readonly ref: string;
  readonly commit: string;
  readonly resolution: TriageSourceResolution;
}

type TriageEntry =
  | { readonly kind: "cli"; readonly launchedAs: string; readonly server: string }
  | { readonly kind: "desktop"; readonly traces: ServerTraceDiagnosticsResult | undefined };

/** The source cache the playbook clones into, one subdirectory per commit hash. */
export const triageSourceCacheDir = (baseDir: string, path: Path.Path) =>
  path.join(baseDir, "source");

function normalizeCommitSha(
  value: unknown,
): { readonly sha: string; readonly isFull: boolean } | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!COMMIT_SHA_PATTERN.test(trimmed)) return undefined;
  return { sha: trimmed.toLowerCase(), isFull: isFullCommitSha(trimmed) };
}

function readPackagedDesktopCommitHash(): string | undefined {
  try {
    const appPackagePath = NodePath.resolve(import.meta.dirname, "../../package.json");
    if (!NodeFS.existsSync(appPackagePath)) return undefined;
    const parsed = JSON.parse(NodeFS.readFileSync(appPackagePath, "utf8")) as {
      readonly name?: unknown;
      readonly tabsCommitHash?: unknown;
    };
    if (parsed.name !== "tabs-desktop") return undefined;
    return typeof parsed.tabsCommitHash === "string" ? parsed.tabsCommitHash : undefined;
  } catch {
    return undefined;
  }
}

export function resolveTriageRevisionMetadata(options?: {
  readonly version?: string | undefined;
  readonly commitHash?: string | undefined;
  readonly repositoryUrl?: string | undefined;
}): TriageRevisionMetadata {
  const version = options?.version ?? packageJson.version;
  const releaseTag = `v${version}`;
  const repositoryUrl = options?.repositoryUrl ?? TABS_REPOSITORY_URL;

  const explicit = normalizeCommitSha(options?.commitHash);
  if (explicit !== undefined) {
    return {
      version,
      releaseTag,
      embeddedCommit: explicit.sha,
      embeddedCommitSource: "explicit",
      isFullCommitSha: explicit.isFull,
      repositoryUrl,
    };
  }

  const fromEnv = normalizeCommitSha(process.env.TABS_COMMIT_HASH);
  if (fromEnv !== undefined) {
    return {
      version,
      releaseTag,
      embeddedCommit: fromEnv.sha,
      embeddedCommitSource: "env",
      isFullCommitSha: fromEnv.isFull,
      repositoryUrl,
    };
  }

  const serverPkgCommit = normalizeCommitSha(
    (packageJson as { readonly tabsCommitHash?: unknown }).tabsCommitHash,
  );
  if (serverPkgCommit !== undefined) {
    return {
      version,
      releaseTag,
      embeddedCommit: serverPkgCommit.sha,
      embeddedCommitSource: "server-package",
      isFullCommitSha: serverPkgCommit.isFull,
      repositoryUrl,
    };
  }

  const desktopPkgCommit = normalizeCommitSha(readPackagedDesktopCommitHash());
  if (desktopPkgCommit !== undefined) {
    return {
      version,
      releaseTag,
      embeddedCommit: desktopPkgCommit.sha,
      embeddedCommitSource: "desktop-package",
      isFullCommitSha: desktopPkgCommit.isFull,
      repositoryUrl,
    };
  }

  return {
    version,
    releaseTag,
    isFullCommitSha: false,
    repositoryUrl,
  };
}

/**
 * Picks the exact published tag for `version`, falling back to a full embedded
 * commit revision when available, or `main` when the build has no published tag.
 */
export const pickSourceRef = (
  lsRemoteOutput: string,
  version: string,
  embeddedCommit?: string,
): PickedTriageSourceRef | undefined => {
  const commits = new Map(
    lsRemoteOutput
      .split("\n")
      .map((line) => line.trim().split("\t"))
      .filter((fields): fields is [string, string] => fields.length === 2)
      .map(([commit, ref]) => [ref, commit]),
  );
  const tag = `v${version}`;
  // Annotated tags list the tag object first and the commit as `^{}`.
  const tagCommit = normalizeFullCommitSha(
    commits.get(`refs/tags/${tag}^{}`) ?? commits.get(`refs/tags/${tag}`),
  );
  if (tagCommit !== undefined) {
    return { ref: tag, commit: tagCommit, resolution: "release-tag" };
  }
  const normalizedEmbedded = normalizeFullCommitSha(embeddedCommit);
  if (normalizedEmbedded !== undefined) {
    return {
      ref: `commit ${normalizedEmbedded.slice(0, 12)}`,
      commit: normalizedEmbedded,
      resolution: "embedded-commit",
    };
  }
  const mainCommit = normalizeFullCommitSha(commits.get("refs/heads/main"));
  return mainCommit === undefined
    ? undefined
    : { ref: "main", commit: mainCommit, resolution: "main-fallback" };
};

function formatReleaseTagNote(version: string): string {
  return /^[^-+]+-(?:nightly|preview)\./.test(version)
    ? `v${version} (prerelease build; if this tag does not exist, clone main)`
    : `v${version}`;
}

function formatTriageTraceSummary(traces: ServerTraceDiagnosticsResult | undefined): string {
  if (traces === undefined) {
    return formatRedactedDiagnostics({ status: "timed-out" });
  }
  // Trace messages, names, causes, and attributes can contain arbitrary credentials.
  // Keep this snapshot to known values before applying the support-bundle redactor.
  return formatRedactedDiagnostics({
    readAt: DateTime.formatIso(traces.readAt),
    recordCount: traces.recordCount,
    parseErrorCount: traces.parseErrorCount,
    failureCount: traces.failureCount,
    interruptionCount: traces.interruptionCount,
    slowSpanCount: traces.slowSpanCount,
    slowSpanThresholdMs: traces.slowSpanThresholdMs,
    partialFailure: Option.getOrElse(traces.partialFailure, () => false),
    errorKind: Option.map(traces.error, (error) => error.kind).pipe(Option.getOrUndefined),
  });
}

function sanitizeSourceReason(error: unknown): string {
  const raw =
    error instanceof Error && error.message.trim().length > 0
      ? error.message.trim()
      : String(error);
  return redactSupportBundleText(raw).slice(0, 400);
}

export interface TriageSourcePrefetchOptions {
  readonly repositoryUrl?: string | undefined;
  readonly version?: string | undefined;
  readonly commitHash?: string | undefined;
  readonly resolveTimeoutMs?: number | undefined;
  readonly cloneTimeoutMs?: number | undefined;
  readonly backgroundScope?: Scope.Scope | undefined;
}

export interface TriageSourcePrefetcher {
  readonly startSourceClone: (
    overrides?: TriageSourcePrefetchOptions,
  ) => Effect.Effect<TriageSourceClone>;
  readonly getProgress: (commit: string) => TriageSourceProgress | undefined;
  readonly awaitActiveClones: () => Effect.Effect<void>;
}

export const makeTriageSourcePrefetcher = Effect.fn("triage.makeSourcePrefetcher")(
  function* (input: {
    readonly baseDir: string;
    readonly git: GitVcsDriver.GitVcsDriver["Service"];
    readonly fs: FileSystem.FileSystem;
    readonly path: Path.Path;
    readonly scope?: Scope.Scope | undefined;
    readonly defaults?: TriageSourcePrefetchOptions | undefined;
  }) {
    const { baseDir, git, fs, path, scope } = input;
    const platform = yield* HostProcessPlatform;
    const sourceDir = triageSourceCacheDir(baseDir, path);
    // Beside the cache, not in it: the playbook has agents prune the cache, and a
    // clone in progress must not look like a stale entry. Same filesystem, so the
    // finished clone moves in with a rename. Never remove stagingDir recursively
    // on startup because CLI/other instances may have active clone-* directories inside it.
    const stagingDir = `${sourceDir}-staging`;

    const runGit = (
      operation: string,
      cwd: string,
      args: ReadonlyArray<string>,
      timeoutMs: number,
      progress?: GitVcsDriver.ExecuteGitProgress,
    ) =>
      git.execute({
        operation: `TriageService.${operation}`,
        cwd,
        args,
        timeoutMs,
        env: GIT_ENV,
        ...(progress === undefined ? {} : { progress }),
      });

    // Release tags never move, so one lookup per (repo, version) serves later sessions.
    const releaseSourceCache = new Map<string, PickedTriageSourceRef>();
    // Commits with a clone running, so concurrent sessions share one background clone.
    const cloning = new Set<string>();
    const progressByCommit = new Map<string, TriageSourceProgress>();
    const activeFibers = new Set<Fiber.Fiber<void, never>>();

    const updateProgress = (
      commit: string,
      ref: string,
      directory: string,
      phase: TriageSourceClonePhase,
      detail?: string,
    ) => {
      const now = Date.now();
      const existing = progressByCommit.get(commit);
      progressByCommit.set(commit, {
        commit,
        ref,
        directory,
        phase,
        startedAtMs: existing?.startedAtMs ?? now,
        updatedAtMs: now,
        ...(detail === undefined
          ? {}
          : { detail: redactSupportBundleText(detail).slice(0, MAX_PROGRESS_DETAIL_CHARS) }),
      });
    };

    const checkExistingCheckout = Effect.fn("TriageService.checkExistingCheckout")(function* (
      directory: string,
      expectedCommit: string,
    ) {
      if (!(yield* fs.exists(directory))) {
        return { exists: false as const };
      }
      // Without its own .git, rev-parse would read a parent repository.
      const head = (yield* fs.exists(path.join(directory, ".git")))
        ? yield* runGit(
            "checkSource",
            directory,
            hardenedCloneGitArgs(platform, ["rev-parse", "HEAD"]),
            CHECK_SOURCE_TIMEOUT_MS,
          ).pipe(
            Effect.timeoutOption(Duration.millis(CHECK_SOURCE_TIMEOUT_MS)),
            Effect.map(
              Option.match({
                onNone: () => "",
                onSome: (result) => result.stdout.trim().toLowerCase(),
              }),
            ),
            Effect.orElseSucceed(() => ""),
          )
        : "";
      return { exists: true as const, matches: head === expectedCommit.toLowerCase() };
    });

    const resolveSource = Effect.fn("TriageService.resolveSource")(function* (
      revision: TriageRevisionMetadata,
      resolveTimeoutMs: number,
    ) {
      const cacheKey = `${revision.repositoryUrl}\0${revision.version}\0${revision.embeddedCommit ?? ""}`;
      const cached = releaseSourceCache.get(cacheKey);
      if (cached !== undefined && cached.resolution !== "main-fallback") {
        return cached;
      }

      const tagRef = `refs/tags/${revision.releaseTag}`;
      const listedExit = yield* Effect.exit(
        runGit(
          "resolveSourceRef",
          sourceDir,
          ["ls-remote", revision.repositoryUrl, tagRef, `${tagRef}^{}`, "refs/heads/main"],
          // Triage still starts without source; a dead network should not stall it.
          resolveTimeoutMs,
        ).pipe(
          Effect.timeoutOrElse({
            duration: Duration.millis(resolveTimeoutMs),
            orElse: () =>
              Effect.fail(
                new Error(`Timed out resolving source ref after ${String(resolveTimeoutMs)}ms.`),
              ),
          }),
        ),
      );

      if (Exit.isFailure(listedExit)) {
        // Offline recoverable fallback: if an exact full commit SHA is embedded and
        // already cached locally, reuse it without failing.
        if (revision.isFullCommitSha && revision.embeddedCommit !== undefined) {
          const localDir = path.join(sourceDir, revision.embeddedCommit);
          const existing = yield* checkExistingCheckout(localDir, revision.embeddedCommit);
          if (existing.exists && existing.matches) {
            const offlineExact: PickedTriageSourceRef = {
              ref: `commit ${revision.embeddedCommit.slice(0, 12)}`,
              commit: revision.embeddedCommit,
              resolution: "embedded-commit",
            };
            releaseSourceCache.set(cacheKey, offlineExact);
            return offlineExact;
          }
        }
        return yield* Effect.failCause(listedExit.cause);
      }

      const source = pickSourceRef(
        listedExit.value.stdout,
        revision.version,
        revision.isFullCommitSha ? revision.embeddedCommit : undefined,
      );
      if (source !== undefined && source.resolution !== "main-fallback") {
        releaseSourceCache.set(cacheKey, source);
      }
      return source;
    });

    const cloneSource = Effect.fn("TriageService.cloneSource")(function* (
      repositoryUrl: string,
      ref: string,
      rawCommit: string,
      cloneTimeoutMs: number,
    ) {
      const commit = normalizeFullCommitSha(rawCommit);
      if (commit === undefined) {
        return yield* Effect.fail(new Error(`Refusing non-SHA triage commit: ${rawCommit}`));
      }
      const directory = path.join(sourceDir, commit);
      updateProgress(commit, ref, directory, "initializing");
      yield* fs.makeDirectory(stagingDir, { mode: 0o700, recursive: true });
      const staging = yield* fs.makeTempDirectory({ directory: stagingDir, prefix: "clone-" });

      yield* Effect.gen(function* () {
        yield* runGit(
          "initSource",
          staging,
          hardenedCloneGitArgs(platform, ["init", "--quiet"]),
          CHECK_SOURCE_TIMEOUT_MS,
        );
        yield* runGit(
          "addSourceRemote",
          staging,
          ["remote", "add", "origin", repositoryUrl],
          CHECK_SOURCE_TIMEOUT_MS,
        );
        updateProgress(commit, ref, directory, "fetching");
        yield* runGit(
          "fetchSource",
          staging,
          hardenedCloneGitArgs(platform, [
            "fetch",
            "--depth",
            "1",
            "--filter=blob:none",
            "origin",
            commit,
          ]),
          cloneTimeoutMs,
          {
            onStderrLine: (line) =>
              Effect.sync(() => {
                const trimmed = line.trim();
                if (trimmed.length > 0) {
                  updateProgress(commit, ref, directory, "fetching", trimmed);
                }
              }),
          },
        );
        updateProgress(commit, ref, directory, "checking-out");
        yield* runGit(
          "checkoutSource",
          staging,
          hardenedCloneGitArgs(platform, ["checkout", "--quiet", "FETCH_HEAD"]),
          cloneTimeoutMs,
        );
        const stagedHeadResult = yield* runGit(
          "verifyStagingHead",
          staging,
          hardenedCloneGitArgs(platform, ["rev-parse", "HEAD"]),
          CHECK_SOURCE_TIMEOUT_MS,
        ).pipe(
          Effect.timeoutOrElse({
            duration: Duration.millis(CHECK_SOURCE_TIMEOUT_MS),
            orElse: () =>
              Effect.fail(new Error(`Timed out verifying staged checkout HEAD for ${commit}.`)),
          }),
        );
        const stagedHead = stagedHeadResult.stdout.trim().toLowerCase();
        if (stagedHead !== commit) {
          return yield* Effect.fail(
            new Error(
              `Staged checkout HEAD (${stagedHead || "empty"}) did not match expected commit ${commit}.`,
            ),
          );
        }
        updateProgress(commit, ref, directory, "finalizing");
        yield* fs.rename(staging, directory).pipe(
          // A concurrent session may have renamed the same commit first; verify the
          // winner holds a complete matching checkout before reporting cloned.
          Effect.catch((error) =>
            checkExistingCheckout(directory, commit).pipe(
              Effect.flatMap((winner) =>
                winner.exists && winner.matches ? Effect.void : Effect.fail(error),
              ),
            ),
          ),
        );
        updateProgress(commit, ref, directory, "cloned");
      }).pipe(
        Effect.timeoutOrElse({
          duration: Duration.millis(cloneTimeoutMs),
          orElse: () =>
            Effect.fail(new Error(`Source clone timed out after ${String(cloneTimeoutMs)}ms.`)),
        }),
        Effect.tapError((error) =>
          Effect.sync(() => {
            updateProgress(commit, ref, directory, "failed", sanitizeSourceReason(error));
          }),
        ),
        // Gone after a successful rename; otherwise a failed or losing clone.
        Effect.ensuring(fs.remove(staging, { recursive: true }).pipe(Effect.ignore)),
      );
    });

    const startSourceClone: TriageSourcePrefetcher["startSourceClone"] = Effect.fn(
      "TriageService.startSourceClone",
    )(function* (overrides) {
      const merged = {
        repositoryUrl: overrides?.repositoryUrl ?? input.defaults?.repositoryUrl,
        version: overrides?.version ?? input.defaults?.version,
        commitHash: overrides?.commitHash ?? input.defaults?.commitHash,
      };
      const revision = resolveTriageRevisionMetadata(merged);
      const resolveTimeoutMs =
        overrides?.resolveTimeoutMs ??
        input.defaults?.resolveTimeoutMs ??
        DEFAULT_RESOLVE_TIMEOUT_MS;
      const cloneTimeoutMs =
        overrides?.cloneTimeoutMs ?? input.defaults?.cloneTimeoutMs ?? DEFAULT_CLONE_TIMEOUT_MS;
      const shortCommit =
        revision.embeddedCommit !== undefined ? revision.embeddedCommit.slice(0, 12) : undefined;
      const metadataFields = {
        repositoryUrl: revision.repositoryUrl,
        expectedTag: revision.releaseTag,
        ...(shortCommit === undefined ? {} : { shortCommit }),
      };

      const attempt = Effect.gen(function* () {
        yield* fs.makeDirectory(sourceDir, { mode: 0o700, recursive: true });
        const source = yield* resolveSource(revision, resolveTimeoutMs);
        if (source === undefined) {
          return {
            kind: "failed",
            serverVersion: revision.version,
            reason: "the repository listed neither the release tag nor main.",
            ...metadataFields,
          } satisfies TriageSourceClone;
        }

        const validCommit = normalizeFullCommitSha(source.commit);
        if (validCommit === undefined) {
          return {
            kind: "failed",
            serverVersion: revision.version,
            reason: `resolved revision for ${source.ref} is not a full commit SHA.`,
            ...metadataFields,
          } satisfies TriageSourceClone;
        }

        const directory = path.join(sourceDir, validCommit);
        const existing = yield* checkExistingCheckout(directory, source.commit);
        if (existing.exists) {
          if (existing.matches) {
            updateProgress(source.commit, source.ref, directory, "cloned");
            return {
              kind: "cloned",
              directory,
              ref: source.ref,
              commit: source.commit,
              serverVersion: revision.version,
              resolution: source.resolution,
              ...metadataFields,
            } satisfies TriageSourceClone;
          }
          return {
            kind: "failed",
            serverVersion: revision.version,
            reason: `${directory} exists but is not a complete checkout of ${source.commit}. Remove it first.`,
            ...metadataFields,
          } satisfies TriageSourceClone;
        }

        if (!cloning.has(source.commit)) {
          cloning.add(source.commit);
          updateProgress(source.commit, source.ref, directory, "initializing");
          const targetScope =
            overrides?.backgroundScope ?? scope ?? input.defaults?.backgroundScope;
          const backgroundTask = cloneSource(
            revision.repositoryUrl,
            source.ref,
            source.commit,
            cloneTimeoutMs,
          ).pipe(
            Effect.ignoreCause({ log: true }),
            Effect.ensuring(Effect.sync(() => cloning.delete(source.commit))),
          );
          const fiber = yield* targetScope !== undefined
            ? Effect.forkIn(backgroundTask, targetScope)
            : Effect.forkDetach(backgroundTask);
          activeFibers.add(fiber);
          fiber.addObserver(() => {
            activeFibers.delete(fiber);
          });
        }

        return {
          kind: "cloning",
          directory,
          ref: source.ref,
          commit: source.commit,
          serverVersion: revision.version,
          resolution: source.resolution,
          phase: progressByCommit.get(source.commit)?.phase ?? "initializing",
          ...metadataFields,
        } satisfies TriageSourceClone;
      });

      return yield* attempt.pipe(
        Effect.catch((error) =>
          Effect.succeed<TriageSourceClone>({
            kind: "failed",
            serverVersion: revision.version,
            reason: sanitizeSourceReason(error),
            ...metadataFields,
          }),
        ),
      );
    });

    const getProgress = (commit: string) => progressByCommit.get(commit);

    const awaitActiveClones = () =>
      Effect.forEach(Array.from(activeFibers), (fiber) => Fiber.await(fiber), { discard: true });

    return { startSourceClone, getProgress, awaitActiveClones } satisfies TriageSourcePrefetcher;
  },
);

/** Starts in-app triage sessions with version-matched Tabs source prefetch. */
export class TriageService extends Context.Service<
  TriageService,
  {
    readonly prepare: (
      options?: TriageSourcePrefetchOptions & {
        readonly traceMaxFiles?: number | undefined;
        readonly prefetchSource?: boolean | undefined;
      },
    ) => Effect.Effect<{ readonly prompt: string }, ServerPrepareTriageError>;
    readonly startSourceClone: TriageSourcePrefetcher["startSourceClone"];
    readonly getProgress: TriageSourcePrefetcher["getProgress"];
    readonly awaitActiveClones: TriageSourcePrefetcher["awaitActiveClones"];
  }
>()("tabs/diagnostics/TriageService") {}

export const writeTriageSession = Effect.fn("triage.writeSession")(function* (input: {
  readonly baseDir: string;
  readonly paths: ServerConfig.ServerDerivedPaths;
  readonly entry: TriageEntry;
  readonly sourceClone?: TriageSourceClone | undefined;
  readonly revisionMetadata?: TriageRevisionMetadata | undefined;
  readonly version?: string | undefined;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { baseDir, paths, entry } = input;
  const generatedAt = DateTime.formatIso(yield* DateTime.now);
  const parent = path.join(paths.stateDir, "triage");
  yield* fs.makeDirectory(parent, { mode: 0o700, recursive: true });
  const revisionMetadata =
    input.revisionMetadata ?? resolveTriageRevisionMetadata({ version: input.version });
  const version = revisionMetadata.version;
  const os = `${yield* HostProcessPlatform} ${yield* HostProcessArchitecture} (${NodeOS.release()})`;
  const directory = yield* fs.makeTempDirectory({
    directory: parent,
    prefix: `${generatedAt.replaceAll(":", "-").replace(".", "-")}-`,
  });
  return yield* Effect.gen(function* () {
    const contextFilePath = path.join(directory, "context.md");
    const promptFilePath = path.join(
      directory,
      entry.kind === "desktop" ? "triage-playbook.md" : "prompt.md",
    );
    const traceSummaryPath =
      entry.kind === "desktop" ? path.join(directory, "trace-summary.json") : undefined;
    if (entry.kind === "desktop" && traceSummaryPath !== undefined) {
      yield* fs.writeFileString(traceSummaryPath, formatTriageTraceSummary(entry.traces), {
        mode: 0o600,
      });
    }
    yield* fs.writeFileString(
      contextFilePath,
      buildTriageContext({
        generatedAt,
        version,
        releaseTag: formatReleaseTagNote(version),
        os,
        nodeVersion: process.version,
        launchedAs: entry.kind === "cli" ? entry.launchedAs : "Tabs desktop",
        server: entry.kind === "cli" ? entry.server : `running (pid ${String(process.pid)})`,
        ...(traceSummaryPath === undefined ? {} : { traceSummaryPath }),
        ...(input.sourceClone === undefined ? {} : { sourceClone: input.sourceClone }),
        revisionMetadata,
        paths: {
          ...paths,
          serviceLogPath: path.join(paths.logsDir, BOOT_SERVICE_LOG_FILE),
          desktopBackendLogGlob: path.join(paths.logsDir, "server-child*.log*"),
          sourceCacheDir: triageSourceCacheDir(baseDir, path),
        },
      }),
      { mode: 0o600 },
    );
    yield* fs.writeFileString(promptFilePath, buildTriageSeedPrompt(contextFilePath, entry.kind), {
      mode: 0o600,
    });
    return { directory, contextFilePath, promptFilePath };
  }).pipe(
    Effect.onExit((exit) =>
      Exit.isFailure(exit)
        ? fs.remove(directory, { recursive: true }).pipe(Effect.ignore)
        : Effect.void,
    ),
  );
});

export interface PrepareDesktopTriageOptions extends TriageSourcePrefetchOptions {
  /** Opt out (`false`) or force (`true`) source prefetch. Defaults to `true` when GitVcsDriver is present. */
  readonly prefetchSource?: boolean | undefined;
}

export const prefetchTriageSource = Effect.fn("triage.prefetchSource")(function* (input: {
  readonly baseDir: string;
  readonly options?: TriageSourcePrefetchOptions | undefined;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const revisionMetadata = resolveTriageRevisionMetadata(input.options);
  const git = yield* Effect.serviceOption(GitVcsDriver.GitVcsDriver);
  if (Option.isNone(git)) {
    return {
      kind: "skipped",
      serverVersion: revisionMetadata.version,
      reason: "Git driver is unavailable in this runtime.",
      repositoryUrl: revisionMetadata.repositoryUrl,
      expectedTag: revisionMetadata.releaseTag,
      ...(revisionMetadata.embeddedCommit === undefined
        ? {}
        : { shortCommit: revisionMetadata.embeddedCommit.slice(0, 12) }),
    } satisfies TriageSourceClone;
  }
  const prefetcher = yield* makeTriageSourcePrefetcher({
    baseDir: input.baseDir,
    git: git.value,
    fs,
    path,
    scope: input.options?.backgroundScope,
    defaults: input.options,
  });
  return yield* prefetcher.startSourceClone(input.options);
});

export const prepareDesktopTriage = Effect.fn("triage.prepareDesktop")(function* (
  config: ServerConfig.ServerDerivedPaths & {
    readonly baseDir: string;
    readonly traceMaxFiles: number;
  },
  options?: PrepareDesktopTriageOptions,
) {
  const triageService = yield* Effect.serviceOption(TriageService);
  const hasCustomOptions =
    options !== undefined &&
    (options.repositoryUrl !== undefined ||
      options.version !== undefined ||
      options.commitHash !== undefined ||
      options.resolveTimeoutMs !== undefined ||
      options.cloneTimeoutMs !== undefined ||
      options.backgroundScope !== undefined ||
      options.prefetchSource === false);
  if (Option.isSome(triageService) && !hasCustomOptions) {
    return yield* triageService.value.prepare();
  }

  const traces = yield* readTraceDiagnostics({
    traceFilePath: config.serverTracePath,
    maxFiles: config.traceMaxFiles,
  }).pipe(Effect.timeoutOption("5 seconds"));

  const revisionMetadata = resolveTriageRevisionMetadata(options);
  const shouldPrefetch = options?.prefetchSource ?? true;
  const sourceClone = shouldPrefetch
    ? yield* prefetchTriageSource({ baseDir: config.baseDir, options })
    : undefined;

  const { promptFilePath } = yield* writeTriageSession({
    baseDir: config.baseDir,
    paths: config,
    entry: { kind: "desktop", traces: Option.getOrUndefined(traces) },
    sourceClone,
    revisionMetadata,
  }).pipe(Effect.mapError(() => new ServerPrepareTriageError()));
  return {
    prompt: `Read the Tabs triage playbook at ${JSON.stringify(promptFilePath)}. Start by asking me what went wrong.`,
  };
});

export const layer = Layer.effect(
  TriageService,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const git = yield* GitVcsDriver.GitVcsDriver;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const traceDiagnostics = yield* TraceDiagnostics;
    const serviceScope = yield* Effect.scope;
    const prefetcher = yield* makeTriageSourcePrefetcher({
      baseDir: config.baseDir,
      git,
      fs,
      path,
      scope: serviceScope,
    });

    const prepare: TriageService["Service"]["prepare"] = Effect.fn("TriageService.prepare")(
      function* (options) {
        const traces = yield* traceDiagnostics
          .read({
            traceFilePath: config.serverTracePath,
            maxFiles: options?.traceMaxFiles ?? config.traceMaxFiles,
          })
          .pipe(Effect.timeoutOption("5 seconds"));
        const revisionMetadata = resolveTriageRevisionMetadata(options);
        const shouldPrefetch = options?.prefetchSource ?? true;
        const sourceClone = shouldPrefetch
          ? yield* prefetcher.startSourceClone(options)
          : undefined;
        const { promptFilePath } = yield* writeTriageSession({
          baseDir: config.baseDir,
          paths: config,
          entry: { kind: "desktop", traces: Option.getOrUndefined(traces) },
          sourceClone,
          revisionMetadata,
        }).pipe(
          Effect.provideService(FileSystem.FileSystem, fs),
          Effect.provideService(Path.Path, path),
          Effect.mapError(() => new ServerPrepareTriageError()),
        );
        return {
          prompt: `Read the Tabs triage playbook at ${JSON.stringify(promptFilePath)}. Start by asking me what went wrong.`,
        };
      },
    );

    return TriageService.of({
      prepare,
      startSourceClone: prefetcher.startSourceClone,
      getProgress: prefetcher.getProgress,
      awaitActiveClones: prefetcher.awaitActiveClones,
    });
  }),
);

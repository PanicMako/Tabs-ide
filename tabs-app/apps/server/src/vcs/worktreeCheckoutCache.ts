// @effect-diagnostics nodeBuiltinImport:off - Git index stat data needs bigint lstat, which FileSystem lacks.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";

import { GitCommandError } from "@tabs/contracts";
import { HostProcessEnvironment, HostProcessHomeDirectory } from "@tabs/shared/hostProcess";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import { makeCheckoutCloner } from "./CheckoutCloner.ts";
import type * as GitVcsDriver from "./GitVcsDriver.ts";
import { indexEntryStat, parseIndex, restatIndex, type IndexEntryStat } from "./gitIndexStat.ts";

const KEEP_PER_REPOSITORY = 3;
const KEEP_REPOSITORIES = 8;
const TOTAL_SNAPSHOT_BYTES = 2 * 1024 * 1024 * 1024;
const MAX_SNAPSHOT_BYTES = 512 * 1024 * 1024;
const MAX_SNAPSHOT_FILES = 200_000;
const MAX_PENDING_BUILDS = 8;
const GIT_WRITE_TIMEOUT_MS = 300_000;
const GIT_READ_TIMEOUT_MS = 30_000;
// Moving a cached checkout costs about 0.1 ms per changed file when a worktree is created, while
// replacing it means writing and later deleting a whole checkout, which slows the next clone.
const REBUILD_AFTER_CHANGED_FILES = 500;
const UNUSED_REPOSITORY_MS = 30 * 24 * 60 * 60 * 1000;
// Older leftovers came from a crash, not from work in progress. A full build of a huge repository
// can take minutes, and its staging folder's own mtime does not change while files land inside.
const ABANDONED_STAGING_MS = 24 * 60 * 60 * 1000;
const ABANDONED_TRASH_MS = 10 * 60 * 1000;
const STAT_BATCH = 512;
const TREE_ID = /^[0-9a-f]{40}$/;
// `<tree>-<fingerprint>`: checkouts of one tree under different settings never replace each other.
const ENTRY_NAME = /^([0-9a-f]{40})-([0-9a-f]{16})$/;
const GIT_FALSE = new Set(["false", "no", "off", "0"]);
const MAX_LIST_BYTES = 32 * 1024 * 1024;
// 2.42 names its system attributes file, which the fingerprint needs.
const MIN_GIT = [2, 42] as const;
// Settings that can change checkout contents or behavior.
const CHECKOUT_CONFIG =
  "^(core\\.(autocrlf|eol|symlinks|safecrlf|checkroundtripencoding|precomposeunicode|ignorecase|filemode|attributesfile|sparsecheckout|worktree|hookspath|fsmonitor|splitindex|untrackedcache)|filter\\.|lfs\\.|extensions\\.|index\\.|includeif\\.)";
// Keeps cache indexes in the one format the stat rewriter reads.
const CACHE_INDEX_CONFIG = [
  "index.version=2",
  "index.skipHash=false",
  "core.splitIndex=false",
  "core.untrackedCache=false",
  "core.fsmonitor=false",
  "core.sparseCheckout=false",
  // Private builds must not run the repository's hooks.
  "core.hooksPath=/dev/null",
  "submodule.recurse=false",
  "checkout.workers=0",
].flatMap((setting) => ["-c", setting]);

// How a case- and normalization-insensitive volume such as default APFS compares names.
const foldCase = (file: string) => file.normalize("NFC").toLowerCase();

// `check-attr --all -z` output: any `filter` attribute counts, as `unset` can also name a driver.
function namesFilter(output: string): boolean {
  const fields = output.split("\0");
  for (let index = 1; index < fields.length; index += 3) {
    if (fields[index] === "filter") return true;
  }
  return false;
}

/** Every folder that holds one of `paths`, including the root as "". */
function parentDirectories(paths: Iterable<string>): Set<string> {
  const directories = new Set([""]);
  for (const entryPath of paths) {
    for (let slash = entryPath.lastIndexOf("/"); slash > 0; ) {
      const directory = entryPath.slice(0, slash);
      if (directories.has(directory)) break;
      directories.add(directory);
      slash = directory.lastIndexOf("/");
    }
  }
  return directories;
}

class WorktreeCheckoutCacheError extends Schema.TaggedError<WorktreeCheckoutCacheError>()(
  "WorktreeCheckoutCacheError",
  { detail: Schema.String },
) {
  override get message(): string {
    return this.detail;
  }
}

interface CacheEntry {
  readonly directory: string;
  readonly tree: string;
  readonly fingerprint: string;
  readonly mtimeMs: number;
  readonly sizeBytes: number;
}

/**
 * Clones a private, Git-written checkout with APFS copy-on-write, then rewrites the index's stat
 * data so Git trusts the clones without re-reading them. An older cached checkout is moved to the
 * requested tree with `read-tree -m -u`. Undefined where the platform cannot clone a folder.
 */
export const makeWorktreeCheckoutCache = Effect.fn("WorktreeCheckoutCache.make")(function* (input: {
  readonly cacheDir: string;
  readonly execute: GitVcsDriver.GitVcsDriver["Service"]["execute"];
}) {
  const clone = yield* makeCheckoutCloner;
  if (clone === undefined) return undefined;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const scope = yield* Effect.scope;
  const homeDirectory = yield* HostProcessHomeDirectory;
  const environment = yield* HostProcessEnvironment;
  // This Git service inherits the desktop shell's Git environment as well.
  if (
    [
      "GIT_DIR",
      "GIT_COMMON_DIR",
      "GIT_WORK_TREE",
      "GIT_INDEX_FILE",
      "GIT_CONFIG",
      "GIT_ATTR_SOURCE",
    ].some((name) => process.env[name] !== undefined)
  )
    return undefined;
  const builds = yield* Semaphore.make(1);
  const pendingBuilds = new Set<string>();
  // Disabling invalidates every build that started under the previous setting.
  let generation = 0;
  let enabled = true;
  const { cacheDir, execute } = input;

  const git = (
    operation: string,
    cwd: string,
    args: ReadonlyArray<string>,
    env?: NodeJS.ProcessEnv,
    maxOutputBytes = 1_000_000,
    timeoutMs = GIT_READ_TIMEOUT_MS,
  ) =>
    execute({
      operation: `WorktreeCheckoutCache.git.${operation}`,
      cwd,
      args,
      allowNonZeroExit: true,
      timeoutMs,
      maxOutputBytes,
      ...(env ? { env } : {}),
    }).pipe(
      Effect.map((result) =>
        result.exitCode === 0 && !result.stdoutTruncated ? result.stdout : null,
      ),
      Effect.orElseSucceed(() => null),
    );

  const gitSupported = yield* Effect.cached(
    git("version", homeDirectory, ["version"]).pipe(
      Effect.map((stdout) => {
        const match = stdout?.match(/git version (\d+)\.(\d+)/);
        if (!match) return false;
        const [major, minor] = [Number(match[1]), Number(match[2])];
        return major > MIN_GIT[0] || (major === MIN_GIT[0] && minor >= MIN_GIT[1]);
      }),
    ),
  );

  const describe = Effect.fn("WorktreeCheckoutCache.describe")(function* (
    cwd: string,
    rev: string,
  ) {
    if (rev.startsWith("-")) return null;
    const stdout = yield* git("describe", cwd, [
      "rev-parse",
      "--path-format=absolute",
      "--git-common-dir",
      "--show-object-format",
      "--git-path",
      "hooks",
      `${rev}^{commit}`,
      `${rev}^{tree}`,
    ]);
    const [commonDir, objectFormat, hooks, commit, tree] = stdout?.trimEnd().split("\n") ?? [];
    if (
      !commonDir ||
      objectFormat !== "sha1" ||
      !hooks ||
      !commit ||
      !TREE_ID.test(commit) ||
      !tree ||
      !TREE_ID.test(tree)
    ) {
      return null;
    }
    const realCommonDir = yield* fileSystem.realPath(commonDir);
    const repositoryKey = NodeCrypto.createHash("sha256")
      .update(realCommonDir)
      .digest("hex")
      .slice(0, 16);
    return {
      commonDir,
      tree,
      hooksDir: path.resolve(cwd, hooks),
      bucket: path.join(cacheDir, repositoryKey),
    };
  });

  const systemAttributePath = yield* Effect.cached(
    git("systemAttributes", homeDirectory, ["var", "GIT_ATTR_SYSTEM"]),
  );
  const hasCheckoutHooks = Effect.fn("WorktreeCheckoutCache.hasCheckoutHooks")(function* (target: {
    readonly hooksDir: string;
  }) {
    if (!(yield* fileSystem.exists(target.hooksDir))) return false;
    const names = yield* fileSystem.readDirectory(target.hooksDir);
    return names.some((name) => !name.endsWith(".sample"));
  });

  // Null for setups the cache cannot reproduce, such as sparse checkouts.
  const fingerprint = Effect.fn("WorktreeCheckoutCache.fingerprint")(function* (
    cwd: string,
    commonDir: string,
  ) {
    const result = yield* execute({
      operation: "WorktreeCheckoutCache.git.fingerprint",
      cwd,
      args: ["config", "--null", "--get-regexp", CHECKOUT_CONFIG],
      allowNonZeroExit: true,
    });
    if (result.exitCode !== 0 && (result.exitCode !== 1 || result.stderr || result.stdout))
      return null;
    const config = result.stdout;
    if (result.stdoutTruncated || (config.length > 0 && !config.endsWith("\0"))) return null;
    const pairs = config
      .split("\0")
      .filter(Boolean)
      .map((pair) => {
        const newline = pair.indexOf("\n");
        return newline < 0
          ? ([pair, ""] as const)
          : ([pair.slice(0, newline), pair.slice(newline + 1)] as const);
      });
    // Git must own worktrees that have custom hooks or custom index behavior. Check both
    // the source and the registered worktree so includeIf rules are evaluated in both contexts.
    if (
      pairs.some(
        ([key, value]) =>
          key === "core.hookspath" ||
          key === "core.worktree" ||
          key.startsWith("index.") ||
          key.startsWith("includeif.") ||
          ([
            "core.sparsecheckout",
            "core.fsmonitor",
            "core.splitindex",
            "core.untrackedcache",
          ].includes(key) &&
            !GIT_FALSE.has(value.toLowerCase())),
      )
    )
      return null;
    const attributesFile = pairs
      .findLast(([key]) => key === "core.attributesfile")?.[1]
      ?.replace(/^~(?=$|\/)/, homeDirectory);
    // Git reads a relative path from each checkout, which differs between the cache and the worktree.
    if (attributesFile !== undefined && !path.isAbsolute(attributesFile)) return null;
    const system = yield* systemAttributePath;
    // Git returns exit 1 when no system attributes file is configured.
    if (system === null && environment.GIT_ATTR_NOSYSTEM !== "1") return null;
    const attributePaths = [
      ...(system?.trimEnd() ? [system.trimEnd()] : []),
      path.join(commonDir, "info", "attributes"),
      attributesFile ??
        path.join(
          environment.XDG_CONFIG_HOME || path.join(homeDirectory, ".config"),
          "git",
          "attributes",
        ),
    ];
    const attributes = yield* Effect.forEach(attributePaths, (file) =>
      Effect.gen(function* () {
        if (!(yield* fileSystem.exists(file))) return new Uint8Array();
        const info = yield* fileSystem.stat(file);
        if (info.type !== "File" || info.size > 1024n * 1024n) {
          return yield* new WorktreeCheckoutCacheError({ detail: "unsupported attributes file" });
        }
        return yield* fileSystem.readFile(file);
      }),
    );
    const hash = NodeCrypto.createHash("sha256").update(config).update(String(process.umask()));
    for (const contents of attributes) hash.update("\0").update(contents);
    return hash.digest("hex").slice(0, 16);
  });

  const privateDirectory = (directory: string) =>
    Effect.tryPromise({
      try: () => NodeFSP.lstat(directory),
      catch: (cause) =>
        new WorktreeCheckoutCacheError({ detail: `could not inspect ${directory}: ${cause}` }),
    }).pipe(
      Effect.filterOrFail(
        (info) => info.isDirectory() && (info.mode & 0o077) === 0,
        () => new WorktreeCheckoutCacheError({ detail: `invalid cache directory: ${directory}` }),
      ),
    );

  const listEntries = Effect.fn("WorktreeCheckoutCache.listEntries")(function* (bucket: string) {
    const names = yield* privateDirectory(bucket).pipe(
      Effect.andThen(fileSystem.readDirectory(bucket)),
      Effect.orElseSucceed(() => []),
    );
    const entries = yield* Effect.forEach(
      names.flatMap((name) => {
        const match = ENTRY_NAME.exec(name);
        return match ? [{ name, tree: match[1]!, fingerprint: match[2]! }] : [];
      }),
      ({ name, tree, fingerprint: entryFingerprint }) => {
        const directory = path.join(bucket, name);
        return Effect.gen(function* () {
          const info = yield* privateDirectory(directory);
          const recordedSize = yield* fileSystem.readFileString(path.join(directory, "size"));
          const sizeBytes = Number(recordedSize);
          if (!/^\d+$/u.test(recordedSize) || sizeBytes > MAX_SNAPSHOT_BYTES) {
            return yield* new WorktreeCheckoutCacheError({ detail: "invalid cache entry size" });
          }
          return {
            directory,
            tree,
            fingerprint: entryFingerprint,
            mtimeMs: info.mtimeMs,
            sizeBytes,
          } satisfies CacheEntry;
        }).pipe(Effect.option);
      },
      { concurrency: 8 },
    );
    return entries
      .flatMap((entry) => (Option.isSome(entry) ? [entry.value] : []))
      .toSorted((left, right) => right.mtimeMs - left.mtimeMs);
  });

  const touch = (target: string) =>
    Clock.currentTimeMillis.pipe(
      Effect.flatMap((now) =>
        Effect.tryPromise({
          try: () => NodeFSP.utimes(target, now / 1000, now / 1000),
          catch: (cause) =>
            new WorktreeCheckoutCacheError({ detail: `could not touch ${target}: ${cause}` }),
        }),
      ),
      Effect.ignore,
    );

  // Untraced: one stat per tracked file, already covered by the caller's span.
  const statEntries = Effect.fnUntraced(function* (root: string, paths: ReadonlyArray<string>) {
    return yield* Effect.tryPromise({
      try: async () => {
        const stats: Array<IndexEntryStat | undefined> = [];
        for (let start = 0; start < paths.length; start += STAT_BATCH) {
          const batch = await Promise.all(
            paths.slice(start, start + STAT_BATCH).map((entryPath) =>
              NodeFSP.lstat(`${root}/${entryPath}`, { bigint: true }).then(
                indexEntryStat,
                (error) => {
                  if (error?.code === "ENOENT") return undefined;
                  throw error;
                },
              ),
            ),
          );
          stats.push(...batch);
        }
        return stats;
      },
      catch: (cause) =>
        new WorktreeCheckoutCacheError({ detail: `could not stat ${root}: ${cause}` }),
    });
  });

  /**
   * Writes `target` from the index at `source` with stat data from the files under `root`, and
   * returns what it read. Null when the index or the files cannot be trusted.
   */
  const restate = Effect.fn("WorktreeCheckoutCache.restate")(function* (input: {
    readonly source: string;
    readonly target: string;
    readonly root: string;
    readonly verify: boolean;
    readonly verifySource?: boolean;
  }) {
    const parsed = parseIndex(yield* fileSystem.readFile(input.source));
    if (parsed === null) return null;
    const paths = parsed.entries.map((entry) => entry.path);
    const stats = yield* statEntries(input.root, paths);
    const restated = restatIndex(parsed, stats, input);
    if (restated === null) return null;
    const temporary = `${input.target}.t3-${NodeCrypto.randomUUID()}`;
    yield* Effect.uninterruptible(
      fileSystem
        .writeFile(temporary, restated)
        .pipe(Effect.andThen(fileSystem.rename(temporary, input.target))),
    );

    return { paths, stats };
  });

  // Untraced: one stat per folder, already covered by the caller's span.
  const directoryTimes = Effect.fnUntraced(function* (
    root: string,
    directories: ReadonlyArray<string>,
  ) {
    return yield* Effect.tryPromise({
      try: async () => {
        const times: string[] = [];
        for (let start = 0; start < directories.length; start += STAT_BATCH) {
          const batch = await Promise.all(
            directories.slice(start, start + STAT_BATCH).map(async (directory) => {
              const info = await NodeFSP.lstat(directory === "" ? root : `${root}/${directory}`, {
                bigint: true,
              });
              if (!info.isDirectory()) throw new Error("cached directory changed type");
              return `${info.mtimeNs}:${info.ctimeNs}`;
            }),
          );
          times.push(...batch);
        }
        return times;
      },
      catch: (cause) =>
        new WorktreeCheckoutCacheError({ detail: `could not stat folders in ${root}: ${cause}` }),
    });
  });

  // Adding or removing a file changes its folder's mtime, so this catches files the index lacks.
  const recordDirectories = Effect.fn("WorktreeCheckoutCache.recordDirectories")(function* (
    entryDirectory: string,
    recorded: {
      readonly paths: ReadonlyArray<string>;
      readonly stats: ReadonlyArray<IndexEntryStat | undefined>;
    },
  ) {
    const directories = parentDirectories(recorded.paths);
    for (const [index, entryPath] of recorded.paths.entries()) {
      if (recorded.stats[index]?.kind === "directory") directories.add(entryPath);
    }
    // Folders whose names differ only in case share one spelling on disk, which depends on history.
    const folded = new Set([...directories].map((directory) => foldCase(directory)));
    if (folded.size !== directories.size) {
      return yield* new WorktreeCheckoutCacheError({ detail: "folder names differ only in case" });
    }
    const list = [...directories];
    const root = path.join(entryDirectory, "files");
    const times = yield* directoryTimes(root, list);
    yield* fileSystem.writeFileString(
      path.join(entryDirectory, "directories"),
      list.map((directory, index) => `${times[index]}\0${directory}\0`).join(""),
    );
  });

  const directoriesUnchanged = Effect.fn("WorktreeCheckoutCache.directoriesUnchanged")(
    function* (entry: CacheEntry) {
      const recorded = (yield* fileSystem.readFileString(path.join(entry.directory, "directories")))
        .split("\0")
        .slice(0, -1);
      const times = recorded.filter((_, index) => index % 2 === 0);
      const directories = recorded.filter((_, index) => index % 2 === 1);
      const current = yield* directoryTimes(path.join(entry.directory, "files"), directories);
      return directories.length > 0 && current.every((time, index) => time === times[index]);
    },
    (effect) => Effect.orElseSucceed(effect, () => false),
  );

  const changedPaths = Effect.fn("WorktreeCheckoutCache.changedPaths")(function* (
    cwd: string,
    from: string,
    to: string,
  ) {
    const stdout = yield* git("changes", cwd, [
      "diff-tree",
      "-r",
      "-z",
      "--name-status",
      "--no-renames",
      from,
      to,
    ]);
    if (stdout === null || stdout.includes("\uFFFD")) return null;
    const fields = stdout.split("\0");
    const added: Array<string> = [];
    // Added or changed: what `read-tree -m -u` writes itself.
    const written: Array<string> = [];
    let count = 0;
    let attributes = false;
    for (let index = 0; index + 1 < fields.length; index += 2) {
      const [status, file] = [fields[index]!, fields[index + 1]!];
      count++;
      // `read-tree -m -u` leaves unchanged files alone, even when their attributes changed.
      if (file === ".gitattributes" || file.endsWith("/.gitattributes")) attributes = true;
      if (status === "A") added.push(file);
      if (status !== "D") written.push(file);
    }
    return { count, attributes, added, written };
  });

  // A smudge filter's output can depend on the environment and the network, as with Git LFS.
  const usesFilter = Effect.fn("WorktreeCheckoutCache.usesFilter")(function* (
    cwd: string,
    bucket: string,
    tree: string,
  ) {
    // An index of the tree lets `check-attr` read its `.gitattributes` on any Git version.
    const index = path.join(bucket, `.attributes-${NodeCrypto.randomUUID()}`);
    const env = { GIT_INDEX_FILE: index };
    const run = (args: ReadonlyArray<string>, stdin?: string) =>
      execute({
        operation: "WorktreeCheckoutCache.git.filters",
        cwd,
        args,
        env,
        allowNonZeroExit: true,
        maxOutputBytes: MAX_LIST_BYTES,
        ...(stdin === undefined ? {} : { stdin }),
      }).pipe(
        Effect.map((result) =>
          result.exitCode === 0 && !result.stdoutTruncated ? result.stdout : null,
        ),
      );
    return yield* Effect.gen(function* () {
      if ((yield* run([...CACHE_INDEX_CONFIG, "read-tree", tree])) === null) return true;
      const files = yield* run(["ls-files", "-z"]);
      if (files === null || (files.length > 0 && !files.endsWith("\0"))) return true;
      const output = yield* run(["check-attr", "--cached", "--all", "-z", "--stdin"], files);
      return output === null || namesFilter(output);
    }).pipe(
      Effect.orElseSucceed(() => true),
      Effect.ensuring(fileSystem.remove(index).pipe(Effect.ignore)),
    );
  });

  // Attributes come from the cloned `.gitattributes` files, which the move leaves unchanged.
  const writesWithFilter = Effect.fn("WorktreeCheckoutCache.writesWithFilter")(function* (
    cwd: string,
    files: ReadonlyArray<string>,
  ) {
    if (files.length === 0) return false;
    const output = yield* execute({
      operation: "WorktreeCheckoutCache.git.filters",
      cwd,
      args: ["check-attr", "--all", "-z", "--stdin"],
      stdin: files.map((file) => `${file}\0`).join(""),
      allowNonZeroExit: true,
      maxOutputBytes: MAX_LIST_BYTES,
    }).pipe(
      Effect.map((result) =>
        result.exitCode === 0 && !result.stdoutTruncated ? result.stdout : null,
      ),
      Effect.orElseSucceed(() => null),
    );
    return output === null || namesFilter(output);
  });

  // Renamed first so nothing clones a half-deleted checkout; deleting a large one takes seconds.
  const discard = Effect.fn("WorktreeCheckoutCache.discard")(
    function* (target: string) {
      const trashed = `${target}.trash-${NodeCrypto.randomUUID()}`;
      yield* fileSystem.rename(target, trashed);
      yield* fileSystem.remove(trashed, { recursive: true });
    },
    // Uninterruptible so a rename is always followed by removal.
    (effect) => Effect.ignore(Effect.uninterruptible(effect)),
  );

  const gitDirOf = Effect.fn("WorktreeCheckoutCache.gitDirOf")(function* (worktreePath: string) {
    const contents = yield* fileSystem.readFileString(path.join(worktreePath, ".git"));
    const gitDir = contents.match(/^gitdir: (.+)$/m)?.[1];
    if (gitDir === undefined) {
      return yield* new WorktreeCheckoutCacheError({
        detail: `${worktreePath} is not a linked worktree`,
      });
    }
    return path.resolve(worktreePath, gitDir.trim());
  });

  // A successful no-checkout registration establishes ownership for rollback.
  const create = Effect.fn("WorktreeCheckoutCache.create")(function* (input: {
    readonly cwd: string;
    readonly worktreePath: string;
    readonly refName: string;
    readonly newRefName?: string | undefined;
    readonly checkoutWorkers?: string;
    readonly timeoutMs: number;
    readonly generation: number;
    readonly claim: Effect.Effect<void>;
  }) {
    const worktreePath = path.resolve(input.cwd, input.worktreePath);
    const workerArgs =
      input.checkoutWorkers === undefined
        ? []
        : ["-c", `checkout.workers=${input.checkoutWorkers}`];
    const prepared = yield* Effect.gen(function* () {
      if (/\r|\n/u.test(worktreePath) || input.generation !== generation || !(yield* gitSupported))
        return null;
      const requested = yield* describe(input.cwd, input.refName);
      if (requested === null || (yield* hasCheckoutHooks(requested))) return null;
      yield* privateDirectory(cacheDir);
      const entries = yield* listEntries(requested.bucket);
      if (entries.length === 0 || (yield* fingerprint(input.cwd, requested.commonDir)) === null) {
        return null;
      }
      const existing = yield* Effect.promise(() =>
        NodeFSP.lstat(worktreePath).then(
          () => true,
          (error: NodeJS.ErrnoException) => error.code !== "ENOENT",
        ),
      );
      if (existing) return null;
      const parent = yield* fileSystem.stat(path.dirname(worktreePath));
      const bucket = yield* fileSystem.stat(requested.bucket);
      return bucket.dev === parent.dev ? entries : null;
    }).pipe(Effect.orElseSucceed(() => null));
    if (prepared === null || input.generation !== generation) return "miss" as const;
    const entries = prepared;

    const populate = Effect.gen(function* () {
      // What Git checked out, which can differ from `requested` when a tag shares the branch name.
      const target = yield* describe(worktreePath, "HEAD");
      if (target === null || (yield* hasCheckoutHooks(target))) return false;
      const worktreeFingerprint = yield* fingerprint(worktreePath, target.commonDir);
      if (worktreeFingerprint === null) return false;
      const compatible = entries.filter((entry) => entry.fingerprint === worktreeFingerprint);
      let base = compatible.find((entry) => entry.tree === target.tree);
      let changes: Effect.Success<ReturnType<typeof changedPaths>> = null;
      for (const entry of base === undefined ? compatible : []) {
        changes = yield* changedPaths(worktreePath, entry.tree, target.tree);
        if (
          changes !== null &&
          !changes.attributes &&
          changes.count < REBUILD_AFTER_CHANGED_FILES
        ) {
          base = entry;
          break;
        }
      }
      if (base === undefined) return false;
      // A cached file changed after Git wrote it; discard the snapshot.
      const reject = (entry: CacheEntry) =>
        Effect.logWarning("worktree checkout cache entry changed; discarding it", {
          directory: entry.directory,
        }).pipe(Effect.andThen(discard(entry.directory)), Effect.as(false));
      if (!(yield* directoriesUnchanged(base))) return yield* reject(base);
      const files = path.join(base.directory, "files");
      const index = path.join(base.directory, "index");
      const storedIndex = yield* fileSystem.readFile(index).pipe(Effect.option);
      const parsed = Option.isSome(storedIndex) ? parseIndex(storedIndex.value) : null;
      if (parsed === null) return yield* reject(base);
      yield* Effect.all([touch(base.directory), touch(target.bucket)], { discard: true });

      // The worktree folder already holds Git's `.git` file, so its entries are cloned one by one.
      yield* Effect.forEach(
        yield* fileSystem.readDirectory(files),
        (name) => clone(path.join(files, name), path.join(worktreePath, name)),
        { discard: true, concurrency: 4 },
      );
      // Checked again: a file added during the clone would otherwise come along unnoticed.
      if (
        !(yield* directoriesUnchanged(base)) ||
        restatIndex(
          parsed,
          yield* statEntries(
            files,
            parsed.entries.map((entry) => entry.path),
          ),
          { verify: true, verifySource: true },
        ) === null
      )
        return yield* reject(base);
      // Configuration or hooks may have changed while the snapshot was being cloned.
      if (
        (yield* hasCheckoutHooks(target)) ||
        (yield* fingerprint(worktreePath, target.commonDir)) !== worktreeFingerprint
      )
        return false;
      const restated = yield* restate({
        source: path.join(base.directory, "index"),
        target: path.join(yield* gitDirOf(worktreePath), "index"),
        root: worktreePath,
        verify: true,
      });
      if (restated === null) return yield* reject(base);
      if (base.tree === target.tree || changes === null) return true;
      // On a case-insensitive volume an added path can land on a file the cached tree kept.
      const names = new Map(restated.paths.map((file) => [foldCase(file), file]));
      // A new folder whose name differs only in case can keep the cached spelling.
      const keptFolders = parentDirectories(restated.paths);
      for (const [index, file] of restated.paths.entries()) {
        if (restated.stats[index]?.kind === "directory") keptFolders.add(file);
      }
      const spellings = new Map(
        [...keptFolders].map((directory) => [foldCase(directory), directory]),
      );
      for (const file of changes.added) {
        const existingName = names.get(foldCase(file));
        if (existingName !== undefined && existingName !== file) return false;
        names.set(foldCase(file), file);
        for (const directory of parentDirectories([file])) {
          const existing = spellings.get(foldCase(directory));
          if (existing !== undefined && existing !== directory) return false;
          spellings.set(foldCase(directory), directory);
        }
      }
      // A smudge filter run here would see the cached index, not the one Git builds from scratch.
      if (yield* writesWithFilter(worktreePath, changes.written)) return false;
      // Hooks off: a hook the move adds runs with Git's checkout environment there, so its
      // presence afterwards means the caller falls back to that checkout.
      const moved = yield* git(
        "update",
        worktreePath,
        [
          ...workerArgs,
          "-c",
          "core.hooksPath=/dev/null",
          "-c",
          "submodule.recurse=false",
          "read-tree",
          "-m",
          "-u",
          base.tree,
          target.tree,
        ],
        undefined,
        undefined,
        input.timeoutMs,
      );
      if (moved === null || (yield* hasCheckoutHooks(target))) return false;
      return true;
    });

    const run = (cwd: string, args: ReadonlyArray<string>) =>
      execute({
        operation: "GitVcsDriver.createWorktree",
        cwd,
        args,
        timeoutMs: input.timeoutMs,
      });
    const registration = Effect.gen(function* () {
      const gitDir = yield* gitDirOf(worktreePath);
      const { dev, ino } = yield* fileSystem.stat(gitDir);
      return `${gitDir}:${dev}:${ino}`;
    });
    const rollback = (ownedRegistration: string) =>
      Effect.gen(function* () {
        if ((yield* registration) !== ownedRegistration) {
          return yield* new WorktreeCheckoutCacheError({ detail: "worktree registration changed" });
        }
        yield* run(input.cwd, ["worktree", "remove", "--force", "--", worktreePath]);
      }).pipe(
        Effect.mapError(
          (cause) =>
            new GitCommandError({
              operation: "GitVcsDriver.createWorktree",
              cwd: input.cwd,
              command: "git worktree remove",
              detail: "Could not remove a partially populated worktree.",
              cause,
            }),
        ),
      );
    return yield* Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        yield* run(input.cwd, [
          ...workerArgs,
          "worktree",
          "add",
          "--no-checkout",
          ...(input.newRefName ? ["-b", input.newRefName] : []),
          "--",
          worktreePath,
          input.refName,
        ]);
        const ownedRegistration = yield* registration.pipe(
          Effect.mapError(
            (cause) =>
              new GitCommandError({
                operation: "GitVcsDriver.createWorktree",
                cwd: input.cwd,
                command: "git worktree add",
                detail: "Could not read the new worktree registration.",
                cause,
              }),
          ),
        );
        const removePartial = rollback(ownedRegistration);
        const populated = yield* restore(populate).pipe(
          Effect.catch((cause) =>
            Effect.logDebug("Worktree cache population failed", { cause }).pipe(Effect.as(false)),
          ),
          Effect.onExit((exit) => (Exit.isFailure(exit) ? removePartial : Effect.void)),
        );
        if (!populated) {
          yield* removePartial;
          // Git already created and configured -b. Reuse its branch for the normal checkout.
          return input.newRefName ? ("branch-created" as const) : ("miss" as const);
        }
        yield* input.claim;
        return "hit" as const;
      }),
    );
  });

  const removeIfAbandoned = Effect.fn("WorktreeCheckoutCache.removeIfAbandoned")(
    function* (target: string, maxAgeMs: number) {
      const info = yield* fileSystem.stat(target);
      const modified = Option.getOrUndefined(info.mtime)?.getTime() ?? 0;
      if ((yield* Clock.currentTimeMillis) - modified > maxAgeMs) {
        yield* fileSystem.remove(target, { recursive: true });
      }
    },
    (effect) => Effect.ignore(effect),
  );

  const canCacheTree = Effect.fn("WorktreeCheckoutCache.canCacheTree")(function* (
    cwd: string,
    tree: string,
  ) {
    const listing = yield* git(
      "size",
      cwd,
      ["ls-tree", "-r", "-l", "-z", tree],
      undefined,
      MAX_LIST_BYTES,
    );
    if (
      listing === null ||
      listing.includes("\uFFFD") ||
      (listing.length > 0 && !listing.endsWith("\0"))
    )
      return false;
    const records = listing.split("\0");
    if (records.length - 1 > MAX_SNAPSHOT_FILES) return false;
    let bytes = 0;
    for (const record of records) {
      if (record === "") break;
      const metadata = record.slice(0, record.indexOf("\t"));
      const match = /^(\d+) (blob|commit) [0-9a-f]{40} +([0-9]+|-)$/u.exec(metadata);
      if (match === null) return false;
      if (match[2] === "blob") bytes += Number(match[3]);
      if (!Number.isFinite(bytes) || bytes > MAX_SNAPSHOT_BYTES) return false;
    }
    return true;
  });

  /** Caches the tree checked out in `worktreePath`, unless a cached checkout is already close to it. */
  const build = Effect.fn("WorktreeCheckoutCache.build")(function* (
    worktreePath: string,
    // From before the worktree was checked out, so a `clear` during the checkout also counts.
    generationAtStart: number,
  ) {
    if (generation !== generationAtStart || !(yield* gitSupported)) return;
    const target = yield* describe(worktreePath, "HEAD");
    if (target === null || (yield* hasCheckoutHooks(target))) return;
    const entryFingerprint = yield* fingerprint(worktreePath, target.commonDir);
    if (entryFingerprint === null) return;
    const entryName = `${target.tree}-${entryFingerprint}`;
    const worktreeInfo = yield* fileSystem.stat(worktreePath);
    yield* fileSystem.makeDirectory(cacheDir, { recursive: true, mode: 0o700 });
    const cacheInfo = yield* privateDirectory(cacheDir);
    if (worktreeInfo.dev !== cacheInfo.dev) return;
    const entries = yield* listEntries(target.bucket);
    const compatible = entries.filter((entry) => entry.fingerprint === entryFingerprint);
    if (compatible.some((entry) => entry.tree === target.tree)) return;
    // Skip when a cached checkout is close enough to move forward cheaply.
    for (const entry of compatible) {
      const changes = yield* changedPaths(worktreePath, entry.tree, target.tree);
      if (changes !== null && !changes.attributes && changes.count < REBUILD_AFTER_CHANGED_FILES)
        return;
    }
    if (!(yield* canCacheTree(worktreePath, target.tree))) return;

    const staging = path.join(cacheDir, `.staging-${NodeCrypto.randomUUID()}`);
    const stagingFiles = path.join(staging, "files");
    const stagingIndex = path.join(staging, "index");
    yield* fileSystem.makeDirectory(staging, { mode: 0o700 });
    const withIndex = (args: ReadonlyArray<string>) =>
      git(
        "build",
        worktreePath,
        [...CACHE_INDEX_CONFIG, `--work-tree=${stagingFiles}`, ...args],
        {
          GIT_INDEX_FILE: stagingIndex,
        },
        undefined,
        GIT_WRITE_TIMEOUT_MS,
      );

    const published = yield* Effect.gen(function* () {
      if (yield* usesFilter(worktreePath, staging, target.tree)) return false;
      // Probe directory cloning before spending time and disk on a private checkout.
      const probeSource = path.join(staging, "probe");
      const probeCopy = path.join(staging, "probe-copy");
      yield* fileSystem.makeDirectory(probeSource);
      yield* fileSystem.writeFileString(path.join(probeSource, "file"), "copy on write");
      yield* clone(probeSource, probeCopy);
      yield* fileSystem.remove(probeSource, { recursive: true });
      yield* fileSystem.remove(probeCopy, { recursive: true });
      yield* fileSystem.makeDirectory(stagingFiles);
      if ((yield* withIndex(["read-tree", "--reset", "-u", target.tree])) === null) {
        return yield* new WorktreeCheckoutCacheError({ detail: "git read-tree failed" });
      }
      // Record the files' own stat data; Git leaves racily written entries for a later re-read.
      const recorded = yield* restate({
        source: stagingIndex,
        target: stagingIndex,
        root: stagingFiles,
        verify: false,
      });
      if (recorded === null) {
        return yield* new WorktreeCheckoutCacheError({
          detail: "the cache index has an unsupported format or colliding paths",
        });
      }
      const sizeBytes = recorded.stats.reduce((sum, stat) => sum + (stat?.size ?? 0), 0);
      if (sizeBytes > MAX_SNAPSHOT_BYTES) return false;
      yield* fileSystem.writeFileString(path.join(staging, "size"), String(sizeBytes));
      yield* recordDirectories(staging, recorded);
      if (generation !== generationAtStart) return false;
      yield* fileSystem.makeDirectory(target.bucket, { recursive: true, mode: 0o700 });
      yield* privateDirectory(target.bucket);
      const destination = path.join(target.bucket, entryName);
      if (yield* fileSystem.exists(destination)) yield* discard(destination);
      yield* Effect.uninterruptible(fileSystem.rename(staging, destination));
      return true;
    }).pipe(Effect.ensuring(discard(staging)));
    if (!published) return;

    yield* touch(target.bucket);
    yield* Effect.forEach(
      (yield* listEntries(target.bucket)).slice(KEEP_PER_REPOSITORY),
      (entry) => discard(entry.directory),
      { discard: true },
    );
    const now = yield* Clock.currentTimeMillis;
    const buckets: { directory: string; used: number }[] = [];
    for (const name of yield* fileSystem.readDirectory(cacheDir)) {
      const bucket = path.join(cacheDir, name);
      if (name.startsWith(".staging-") || name.includes(".trash-")) {
        yield* removeIfAbandoned(
          bucket,
          name.startsWith(".staging-") ? ABANDONED_STAGING_MS : ABANDONED_TRASH_MS,
        );
        continue;
      }
      if (!/^[0-9a-f]{16}$/.test(name)) continue;
      const info = yield* fileSystem.stat(bucket).pipe(Effect.option);
      const used = Option.isSome(info)
        ? (Option.getOrUndefined(info.value.mtime)?.getTime() ?? 0)
        : 0;
      if (bucket !== target.bucket && now - used > UNUSED_REPOSITORY_MS) {
        yield* discard(bucket);
      } else {
        buckets.push({ directory: bucket, used });
      }
    }
    const sortedBuckets = buckets.toSorted((left, right) => right.used - left.used);
    yield* Effect.forEach(
      sortedBuckets.slice(KEEP_REPOSITORIES),
      (bucket) => discard(bucket.directory),
      { discard: true },
    );
    const retained = (yield* Effect.forEach(
      sortedBuckets.slice(0, KEEP_REPOSITORIES),
      (bucket) => listEntries(bucket.directory),
      { concurrency: 4 },
    ))
      .flat()
      .toSorted((left, right) => right.mtimeMs - left.mtimeMs);
    let remainingBytes = TOTAL_SNAPSHOT_BYTES;
    for (const entry of retained) {
      if (entry.sizeBytes > remainingBytes) yield* discard(entry.directory);
      else remainingBytes -= entry.sizeBytes;
    }
  });

  /** Caches the worktree's checkout in the background, so the next worktree can clone it. */
  const schedule = (worktreePath: string, generationAtStart: number) =>
    Effect.suspend(() => {
      if (
        generationAtStart !== generation ||
        pendingBuilds.has(worktreePath) ||
        pendingBuilds.size >= MAX_PENDING_BUILDS
      )
        return Effect.void;
      pendingBuilds.add(worktreePath);
      return build(worktreePath, generationAtStart).pipe(
        builds.withPermits(1),
        Effect.ignoreCause({ log: true }),
        Effect.ensuring(Effect.sync(() => pendingBuilds.delete(worktreePath))),
        Effect.forkIn(scope),
        Effect.asVoid,
      );
    });

  /** Drops queued builds and removes existing snapshots when the setting turns off. */
  const setEnabled = (next: boolean) =>
    Effect.suspend(() => {
      enabled = next;
      if (next) return Effect.void;
      generation++;
      return Effect.gen(function* () {
        yield* discard(cacheDir);
        const parent = path.dirname(cacheDir);
        const prefix = `${path.basename(cacheDir)}.trash-`;
        for (const name of yield* fileSystem.readDirectory(parent)) {
          if (name.startsWith(prefix)) {
            yield* removeIfAbandoned(path.join(parent, name), ABANDONED_TRASH_MS);
          }
        }
      }).pipe(Effect.ignore, builds.withPermits(1));
    });

  /** Pass to `schedule` from before a checkout starts. */
  const currentGeneration = Effect.sync(() => (enabled ? generation : undefined));

  return { create, schedule, setEnabled, currentGeneration };
});

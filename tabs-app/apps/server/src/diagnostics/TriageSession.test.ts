import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { GitCommandError } from "@tabs/contracts";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Queue from "effect/Queue";
import * as TestClock from "effect/testing/TestClock";
import { ChildProcessSpawner } from "effect/unstable/process";
import { vi } from "vite-plus/test";

import packageJson from "../../package.json" with { type: "json" };
import { prepareCliTriageSession } from "../cli/triage.ts";
import { deriveServerPaths, ServerConfig } from "../config.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import {
  layer as TriageServiceLayer,
  pickSourceRef,
  prepareDesktopTriage,
  resolveTriageRevisionMetadata,
  TABS_REPOSITORY_URL,
  TriageService,
} from "./TriageSession.ts";
import * as TraceDiagnostics from "./TraceDiagnostics.ts";

const services = TraceDiagnostics.layer.pipe(Layer.provideMerge(NodeServices.layer));

const MAIN_COMMIT = "a1dc856ee61278d0199c36d4bcdef5fdea4d21fe";
const RELEASE_COMMIT = "7027b1f0123456789abcdef0123456789abcdef0";
const EMBEDDED_FULL_COMMIT = "9999999999999999999999999999999999999999";

function gitSubcommand(args: ReadonlyArray<string>): string {
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "-c") {
      i += 1;
      continue;
    }
    return args[i] ?? "";
  }
  return "";
}

function makeMockGitLayer(
  handler: (input: GitVcsDriver.ExecuteGitInput) => Effect.Effect<string, GitCommandError>,
  recorded?: Array<GitVcsDriver.ExecuteGitInput>,
) {
  return Layer.mock(GitVcsDriver.GitVcsDriver)({
    execute: (input) => {
      recorded?.push(input);
      return handler(input).pipe(
        Effect.map((stdout) => ({
          exitCode: ChildProcessSpawner.ExitCode(0),
          stdout,
          stderr: "",
          stdoutTruncated: false,
          stderrTruncated: false,
        })),
      );
    },
  });
}

it.effect("writes independent desktop sessions with credential-free trace summaries", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "tabs-triage-" });
    const paths = yield* deriveServerPaths(baseDir, undefined, { baseDirIsExplicit: true });
    yield* fs.makeDirectory(paths.logsDir, { recursive: true });
    yield* fs.writeFileString(
      paths.serverTracePath,
      JSON.stringify({
        name: "private-span-credential",
        traceId: "trace",
        spanId: "span",
        startTimeUnixNano: "1000000000",
        endTimeUnixNano: "2000000000",
        durationMs: 1000,
        exit: { _tag: "Failure", cause: "private-failure-credential" },
        events: [
          {
            name: "private-warning-credential",
            timeUnixNano: "1500000000",
            attributes: { "effect.logLevel": "Warning", apiKey: "abc" },
          },
        ],
      }) + "\n",
    );

    const config = { ...paths, baseDir, traceMaxFiles: 0 };
    const results = yield* Effect.all(
      [prepareDesktopTriage(config), prepareDesktopTriage(config)],
      { concurrency: "unbounded" },
    );
    const parent = path.join(paths.stateDir, "triage");
    const runs = yield* fs.readDirectory(parent);
    expect(runs).toHaveLength(2);
    for (const run of runs) {
      const directory = path.join(parent, run);
      const context = yield* fs.readFileString(path.join(directory, "context.md"));
      const summary = yield* fs.readFileString(path.join(directory, "trace-summary.json"));
      const playbookPath = path.join(directory, "triage-playbook.md");
      const playbook = yield* fs.readFileString(playbookPath);
      expect(results.some((result) => result.prompt.includes(JSON.stringify(playbookPath)))).toBe(
        true,
      );
      expect(context).toContain("trace-summary.json");
      expect(context).toContain("Source prefetch did not run");
      expect(context).not.toContain(paths.secretsDir);
      expect(context).not.toContain(paths.settingsPath);
      expect(context).not.toContain(paths.dbPath);
      expect(playbook).toContain("Ask the user to supply redacted excerpts");
      expect(JSON.parse(summary)).toMatchObject({ recordCount: 1, failureCount: 1 });
      expect(summary).not.toContain("private-");
      expect(summary).not.toContain("apiKey");
    }
  }).pipe(Effect.provide(services)),
);

it.effect("still prepares a draft when the server has no trace file", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "tabs-triage-" });
    const paths = yield* deriveServerPaths(baseDir, undefined, { baseDirIsExplicit: true });
    yield* prepareDesktopTriage({ ...paths, baseDir, traceMaxFiles: 0 });
    const parent = path.join(paths.stateDir, "triage");
    const [run] = yield* fs.readDirectory(parent);
    const summary = yield* fs.readFileString(path.join(parent, run!, "trace-summary.json"));
    expect(JSON.parse(summary)).toMatchObject({ errorKind: "trace-file-not-found" });
  }).pipe(Effect.provide(services)),
);

it.effect("returns an opaque error and removes a partial session after a write fails", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "tabs-triage-" });
    const paths = yield* deriveServerPaths(baseDir, undefined, { baseDirIsExplicit: true });
    const error = yield* prepareDesktopTriage({ ...paths, baseDir, traceMaxFiles: 0 }).pipe(
      Effect.provideService(FileSystem.FileSystem, {
        ...fs,
        writeFileString: (name, data, options) =>
          name.endsWith("triage-playbook.md")
            ? Effect.fail(
                PlatformError.systemError({
                  _tag: "PermissionDenied",
                  module: "FileSystem",
                  method: "writeFileString",
                  pathOrDescriptor: "private-write-target",
                }),
              )
            : fs.writeFileString(name, data, options),
      }),
      Effect.flip,
    );

    expect(error).toMatchObject({ _tag: "ServerPrepareTriageError" });
    expect(JSON.stringify(error)).not.toContain("private-write-target");
    expect(yield* fs.readDirectory(path.join(paths.stateDir, "triage"))).toEqual([]);
  }).pipe(Effect.provide(services)),
);

it("picks exact release tags, peels annotated tags, prefers full embedded commit over main, and falls back to main", () => {
  expect(
    pickSourceRef(
      `${MAIN_COMMIT}\trefs/heads/main\n${RELEASE_COMMIT}\trefs/tags/v2.10.0\n`,
      "2.10.0",
    ),
  ).toEqual({
    ref: "v2.10.0",
    commit: RELEASE_COMMIT,
    resolution: "release-tag",
  });
  expect(
    pickSourceRef(
      `${MAIN_COMMIT}\trefs/heads/main\n1111111111111111111111111111111111111111\trefs/tags/v2.10.0\n${RELEASE_COMMIT}\trefs/tags/v2.10.0^{}\n`,
      "2.10.0",
    ),
  ).toEqual({
    ref: "v2.10.0",
    commit: RELEASE_COMMIT,
    resolution: "release-tag",
  });
  expect(
    pickSourceRef(`${MAIN_COMMIT}\trefs/heads/main\n`, "2.10.0-nightly.1", EMBEDDED_FULL_COMMIT),
  ).toEqual({
    ref: `commit ${EMBEDDED_FULL_COMMIT.slice(0, 12)}`,
    commit: EMBEDDED_FULL_COMMIT,
    resolution: "embedded-commit",
  });
  expect(
    pickSourceRef(`${MAIN_COMMIT}\trefs/heads/main\n`, "2.10.0-nightly.1", "abcdef123456"),
  ).toEqual({
    ref: "main",
    commit: MAIN_COMMIT,
    resolution: "main-fallback",
  });
  expect(pickSourceRef("", "2.10.0")).toBeUndefined();
  expect(
    pickSourceRef(`../evil\trefs/tags/v2.10.0\nshort12\trefs/heads/main\n`, "2.10.0"),
  ).toBeUndefined();
});

it("resolves embedded revision metadata from explicit option or TABS_COMMIT_HASH env", () => {
  vi.stubEnv("TABS_COMMIT_HASH", EMBEDDED_FULL_COMMIT);
  try {
    expect(resolveTriageRevisionMetadata()).toEqual({
      version: packageJson.version,
      releaseTag: `v${packageJson.version}`,
      embeddedCommit: EMBEDDED_FULL_COMMIT,
      embeddedCommitSource: "env",
      isFullCommitSha: true,
      repositoryUrl: TABS_REPOSITORY_URL,
    });
    expect(resolveTriageRevisionMetadata({ commitHash: "abcdef123456" })).toEqual({
      version: packageJson.version,
      releaseTag: `v${packageJson.version}`,
      embeddedCommit: "abcdef123456",
      embeddedCommitSource: "explicit",
      isFullCommitSha: false,
      repositoryUrl: TABS_REPOSITORY_URL,
    });
  } finally {
    vi.unstubAllEnvs();
  }
});

const readLatestContext = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig;
  const sessions = path.join(config.stateDir, "triage");
  const entries = (yield* fs.readDirectory(sessions)).toSorted();
  return yield* fs.readFileString(path.join(sessions, entries.at(-1)!, "context.md"));
});

it.effect(
  "TriageService deduplicates concurrent clones, disables hooks, preserves sibling staging, and delegates prepareDesktopTriage",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const fetches = yield* Queue.unbounded<void>();
      const releaseFetch = yield* Deferred.make<void>();
      const recorded: Array<GitVcsDriver.ExecuteGitInput> = [];
      const gitLayer = makeMockGitLayer((input) => {
        const command = gitSubcommand(input.args);
        if (command === "ls-remote") {
          return Effect.succeed(`${RELEASE_COMMIT}\trefs/tags/v${packageJson.version}\n`);
        }
        if (command === "fetch") {
          return Queue.offer(fetches, undefined).pipe(
            Effect.andThen(Deferred.await(releaseFetch)),
            Effect.as(""),
          );
        }
        if (command === "rev-parse") {
          return Effect.succeed(`${RELEASE_COMMIT}\n`);
        }
        return Effect.succeed("");
      }, recorded);

      const serverConfigLayer = ServerConfig.layerTest(process.cwd(), {
        prefix: "tabs-triage-svc-",
      });

      yield* Effect.gen(function* () {
        const config = yield* ServerConfig;
        const otherStaging = path.join(config.baseDir, "source-staging", "clone-other-instance");
        yield* fs.makeDirectory(otherStaging, { recursive: true });

        yield* Effect.gen(function* () {
          const triage = yield* TriageService;
          const first = yield* triage.prepare();
          const second = yield* prepareDesktopTriage(config);
          yield* Queue.take(fetches);

          expect(first.prompt).toContain("triage-playbook.md");
          expect(second.prompt).toContain("triage-playbook.md");
          expect(triage.getProgress(RELEASE_COMMIT)?.phase).toBe("fetching");
          expect(yield* fs.exists(otherStaging)).toBe(true);
          expect(
            recorded.filter((entry) => gitSubcommand(entry.args) === "ls-remote"),
          ).toHaveLength(1);
          expect(recorded.find((entry) => gitSubcommand(entry.args) === "ls-remote")?.args[1]).toBe(
            TABS_REPOSITORY_URL,
          );
          expect(recorded.filter((entry) => gitSubcommand(entry.args) === "init")).toHaveLength(1);
          expect(recorded.find((entry) => gitSubcommand(entry.args) === "remote")?.args).toEqual([
            "remote",
            "add",
            "origin",
            TABS_REPOSITORY_URL,
          ]);
          const fetchArgs = recorded.find((entry) => gitSubcommand(entry.args) === "fetch")?.args;
          expect(fetchArgs).toContain(
            "core.hooksPath=" + (process.platform === "win32" ? "NUL" : "/dev/null"),
          );
          expect(fetchArgs).toContain("core.fsmonitor=false");
          expect(fetchArgs?.slice(-6)).toEqual([
            "fetch",
            "--depth",
            "1",
            "--filter=blob:none",
            "origin",
            RELEASE_COMMIT,
          ]);

          const context = yield* readLatestContext;
          expect(context).toContain("The server is cloning");
          expect(context).toContain(RELEASE_COMMIT);
          expect(context).toContain("Wait for it instead of");

          yield* Deferred.succeed(releaseFetch, undefined);
          yield* triage.awaitActiveClones();
          expect(triage.getProgress(RELEASE_COMMIT)?.phase).toBe("cloned");
          expect(yield* fs.exists(otherStaging)).toBe(true);
        }).pipe(Effect.provide(TriageServiceLayer));
      }).pipe(Effect.provide(Layer.mergeAll(serverConfigLayer, gitLayer, services)));
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("reuses a finished checkout without fetching and exposes atomic clone completion", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const recorded: Array<GitVcsDriver.ExecuteGitInput> = [];
    const gitLayer = makeMockGitLayer((input) => {
      const command = gitSubcommand(input.args);
      if (command === "ls-remote") {
        return Effect.succeed(`${RELEASE_COMMIT}\trefs/tags/v${packageJson.version}\n`);
      }
      if (command === "rev-parse") {
        return Effect.succeed(`${RELEASE_COMMIT}\n`);
      }
      return Effect.succeed("");
    }, recorded);

    const testLayer = ServerConfig.layerTest(process.cwd(), { prefix: "tabs-triage-reuse-" }).pipe(
      Layer.provideMerge(gitLayer),
      Layer.provideMerge(services),
    );

    yield* Effect.gen(function* () {
      const config = yield* ServerConfig;
      yield* fs.makeDirectory(path.join(config.baseDir, "source", RELEASE_COMMIT, ".git"), {
        recursive: true,
      });
      const scope = yield* Effect.scope;
      yield* prepareDesktopTriage(config, { backgroundScope: scope });

      expect(recorded.map((entry) => gitSubcommand(entry.args))).toEqual([
        "ls-remote",
        "rev-parse",
      ]);
      const context = yield* readLatestContext;
      expect(context).toContain("The server cloned the source for its own version");
      expect(context).not.toContain(config.secretsDir);
      expect(context).not.toContain(config.settingsPath);
      expect(context).not.toContain(config.dbPath);
    }).pipe(Effect.provide(testLayer));
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("does not trust a source directory without its own .git", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const recorded: Array<GitVcsDriver.ExecuteGitInput> = [];
    const gitLayer = makeMockGitLayer((input) => {
      const command = gitSubcommand(input.args);
      if (command === "ls-remote") {
        return Effect.succeed(`${RELEASE_COMMIT}\trefs/tags/v${packageJson.version}\n`);
      }
      return Effect.succeed(`${RELEASE_COMMIT}\n`);
    }, recorded);

    const testLayer = ServerConfig.layerTest(process.cwd(), { prefix: "tabs-triage-nogit-" }).pipe(
      Layer.provideMerge(gitLayer),
      Layer.provideMerge(services),
    );

    yield* Effect.gen(function* () {
      const config = yield* ServerConfig;
      yield* fs.makeDirectory(path.join(config.baseDir, "source", RELEASE_COMMIT), {
        recursive: true,
      });
      yield* prepareDesktopTriage(config);

      expect(recorded.map((entry) => gitSubcommand(entry.args))).not.toContain("rev-parse");
      expect(yield* readLatestContext).toContain("is not a complete checkout");
    }).pipe(Effect.provide(testLayer));
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("falls back cleanly with a bounded timeout when ls-remote hangs", () =>
  Effect.gen(function* () {
    const lsRemoteStarted = yield* Queue.unbounded<void>();
    const gitLayer = makeMockGitLayer(() =>
      Queue.offer(lsRemoteStarted, undefined).pipe(Effect.andThen(Effect.never)),
    );
    const testLayer = ServerConfig.layerTest(process.cwd(), {
      prefix: "tabs-triage-timeout-",
    }).pipe(Layer.provideMerge(gitLayer), Layer.provideMerge(services));

    yield* Effect.gen(function* () {
      const config = yield* ServerConfig;
      const fiber = yield* prepareDesktopTriage(config, { resolveTimeoutMs: 500 }).pipe(
        Effect.forkChild,
      );
      yield* Queue.take(lsRemoteStarted);
      yield* TestClock.adjust(Duration.millis(500));
      const result = yield* Fiber.join(fiber);

      expect(result.prompt).toContain("triage-playbook.md");
      const context = yield* readLatestContext;
      expect(context).toContain("Timed out resolving source ref after 500ms.");
      expect(context).toContain(TABS_REPOSITORY_URL);
    }).pipe(Effect.provide(testLayer));
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "recovers from ls-remote failures, redacts credentials, and falls back to main when tag is absent",
  () =>
    Effect.gen(function* () {
      const gitFailLayer = makeMockGitLayer(() =>
        Effect.fail(
          new GitCommandError({
            operation: "TriageService.resolveSourceRef",
            command: "git ls-remote",
            cwd: "/",
            detail:
              "fatal: could not read https://user:ghp_secret1234567890abcdef@github.com/PanicMako/Tabs-ide",
          }),
        ),
      );

      const failLayer = ServerConfig.layerTest(process.cwd(), { prefix: "tabs-triage-fail-" }).pipe(
        Layer.provideMerge(gitFailLayer),
        Layer.provideMerge(services),
      );

      yield* Effect.gen(function* () {
        const config = yield* ServerConfig;
        const result = yield* prepareDesktopTriage(config);
        expect(result.prompt).toContain("triage-playbook.md");
        const context = yield* readLatestContext;
        expect(context).toContain("The server could not clone the source");
        expect(context).not.toContain("ghp_secret1234567890abcdef");
        expect(context).toContain("<redacted>@github.com");
      }).pipe(Effect.provide(failLayer));

      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const mainFallbackLayer = ServerConfig.layerTest(process.cwd(), {
        prefix: "tabs-triage-main-",
      }).pipe(
        Layer.provideMerge(
          makeMockGitLayer((input) => {
            const command = gitSubcommand(input.args);
            if (command === "ls-remote") return Effect.succeed(`${MAIN_COMMIT}\trefs/heads/main\n`);
            if (command === "rev-parse") return Effect.succeed(`${MAIN_COMMIT}\n`);
            return Effect.succeed("");
          }),
        ),
        Layer.provideMerge(services),
      );

      yield* Effect.gen(function* () {
        const config = yield* ServerConfig;
        yield* fs.makeDirectory(path.join(config.baseDir, "source", MAIN_COMMIT, ".git"), {
          recursive: true,
        });
        yield* prepareDesktopTriage(config, {
          version: "2.10.0-nightly.20261128.1",
          commitHash: "abcdef123456",
        });
        const context = yield* readLatestContext;
        expect(context).toContain("has no published release tag or full revision metadata");
        expect(context).toContain("build commit prefix abcdef123456");
        expect(context).toContain(`(main, commit ${MAIN_COMMIT})`);
      }).pipe(Effect.provide(mainFallbackLayer));
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("uses cached exact embedded commit offline and supports opt-in CLI prefetch", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const recorded: Array<GitVcsDriver.ExecuteGitInput> = [];
    const offlineGitLayer = makeMockGitLayer((input) => {
      const command = gitSubcommand(input.args);
      if (command === "ls-remote") {
        return Effect.fail(
          new GitCommandError({
            operation: "TriageService.resolveSourceRef",
            command: "git ls-remote",
            cwd: "/",
            detail: "offline",
          }),
        );
      }
      if (command === "rev-parse") {
        return Effect.succeed(`${EMBEDDED_FULL_COMMIT}\n`);
      }
      return Effect.succeed("");
    }, recorded);

    const testLayer = ServerConfig.layerTest(process.cwd(), { prefix: "tabs-triage-cli-" }).pipe(
      Layer.provideMerge(offlineGitLayer),
      Layer.provideMerge(services),
    );

    yield* Effect.gen(function* () {
      const config = yield* ServerConfig;
      yield* fs.makeDirectory(path.join(config.baseDir, "source", EMBEDDED_FULL_COMMIT, ".git"), {
        recursive: true,
      });

      const defaultCli = yield* prepareCliTriageSession({
        baseDir: config.baseDir,
        paths: config,
        prefetchSource: false,
      });
      expect(recorded).toHaveLength(0);
      expect(yield* fs.readFileString(defaultCli.contextFilePath)).not.toContain("## Source");

      const optInCli = yield* prepareCliTriageSession({
        baseDir: config.baseDir,
        paths: config,
        prefetchSource: true,
        prefetchOptions: {
          version: "2.10.0-nightly.20261128.1",
          commitHash: EMBEDDED_FULL_COMMIT,
        },
      });
      const cliContext = yield* fs.readFileString(optInCli.contextFilePath);
      expect(cliContext).toContain("## Source");
      expect(cliContext).toContain("The server cloned the exact build revision");
      expect(cliContext).toContain(EMBEDDED_FULL_COMMIT);
      expect(cliContext).toContain(`Build revision: ${EMBEDDED_FULL_COMMIT} (explicit)`);
    }).pipe(Effect.provide(testLayer));
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("cleans staging directory after a background clone failure and allows retry", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    let shouldFailFetch = true;
    const gitLayer = makeMockGitLayer((input) => {
      const command = gitSubcommand(input.args);
      if (command === "ls-remote") {
        return Effect.succeed(`${RELEASE_COMMIT}\trefs/tags/v${packageJson.version}\n`);
      }
      if (command === "fetch" && shouldFailFetch) {
        return Effect.fail(
          new GitCommandError({
            operation: "TriageService.fetchSource",
            command: "git fetch",
            cwd: input.cwd,
            detail: "transient network error",
          }),
        );
      }
      if (command === "rev-parse") {
        return Effect.succeed(`${RELEASE_COMMIT}\n`);
      }
      return Effect.succeed("");
    });

    const testLayer = TriageServiceLayer.pipe(
      Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "tabs-triage-retry-" })),
      Layer.provideMerge(gitLayer),
      Layer.provideMerge(services),
    );

    yield* Effect.gen(function* () {
      const config = yield* ServerConfig;
      const triage = yield* TriageService;

      const first = yield* triage.startSourceClone();
      expect(first.kind).toBe("cloning");
      yield* triage.awaitActiveClones();
      expect(triage.getProgress(RELEASE_COMMIT)?.phase).toBe("failed");

      const stagingDir = path.join(config.baseDir, "source-staging");
      expect(yield* fs.readDirectory(stagingDir)).toEqual([]);

      shouldFailFetch = false;
      const second = yield* triage.startSourceClone();
      expect(second.kind).toBe("cloning");
      yield* triage.awaitActiveClones();
      expect(triage.getProgress(RELEASE_COMMIT)?.phase).toBe("cloned");
      expect(yield* fs.exists(path.join(config.baseDir, "source", RELEASE_COMMIT))).toBe(true);
    }).pipe(Effect.provide(testLayer));
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "fails before rename when staged checkout HEAD mismatches and verifies rename race winners",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      let stagedHead = MAIN_COMMIT;

      const mismatchLayer = TriageServiceLayer.pipe(
        Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "tabs-triage-head-" })),
        Layer.provideMerge(
          makeMockGitLayer((input) => {
            const command = gitSubcommand(input.args);
            if (command === "ls-remote") {
              return Effect.succeed(`${RELEASE_COMMIT}\trefs/tags/v${packageJson.version}\n`);
            }
            if (command === "rev-parse") {
              return Effect.succeed(`${stagedHead}\n`);
            }
            return Effect.succeed("");
          }),
        ),
        Layer.provideMerge(services),
      );

      yield* Effect.gen(function* () {
        const config = yield* ServerConfig;
        const triage = yield* TriageService;

        const started = yield* triage.startSourceClone();
        expect(started.kind).toBe("cloning");
        yield* triage.awaitActiveClones();
        expect(triage.getProgress(RELEASE_COMMIT)?.phase).toBe("failed");
        expect(triage.getProgress(RELEASE_COMMIT)?.detail).toContain(
          "did not match expected commit",
        );
        expect(yield* fs.exists(path.join(config.baseDir, "source", RELEASE_COMMIT))).toBe(false);
      }).pipe(Effect.provide(mismatchLayer));

      stagedHead = RELEASE_COMMIT;
      let winnerHasGit = false;

      yield* Effect.gen(function* () {
        const config = yield* ServerConfig;
        const targetDir = path.join(config.baseDir, "source", RELEASE_COMMIT);
        const raceFs = {
          ...fs,
          rename: (from: string, to: string) =>
            Effect.gen(function* () {
              if (to === targetDir) {
                yield* fs.makeDirectory(winnerHasGit ? path.join(targetDir, ".git") : targetDir, {
                  recursive: true,
                });
                return yield* Effect.fail(
                  PlatformError.systemError({
                    _tag: "AlreadyExists",
                    module: "FileSystem",
                    method: "rename",
                    pathOrDescriptor: to,
                  }),
                );
              }
              return yield* fs.rename(from, to);
            }),
        };

        const runRaceCase = (hasGit: boolean) =>
          Effect.gen(function* () {
            winnerHasGit = hasGit;
            const triage = yield* TriageService;
            yield* triage.startSourceClone();
            yield* triage.awaitActiveClones();
            return triage.getProgress(RELEASE_COMMIT);
          }).pipe(
            Effect.provide(
              TriageServiceLayer.pipe(
                Layer.provideMerge(
                  makeMockGitLayer((input) => {
                    const command = gitSubcommand(input.args);
                    if (command === "ls-remote") {
                      return Effect.succeed(
                        `${RELEASE_COMMIT}\trefs/tags/v${packageJson.version}\n`,
                      );
                    }
                    if (command === "rev-parse") {
                      return Effect.succeed(`${RELEASE_COMMIT}\n`);
                    }
                    return Effect.succeed("");
                  }),
                ),
                Layer.provideMerge(Layer.succeed(FileSystem.FileSystem, raceFs)),
              ),
            ),
          );

        const corruptWinner = yield* runRaceCase(false);
        expect(corruptWinner?.phase).toBe("failed");
        yield* fs.remove(targetDir, { recursive: true });

        const validWinner = yield* runRaceCase(true);
        expect(validWinner?.phase).toBe("cloned");
      }).pipe(
        Effect.provide(
          ServerConfig.layerTest(process.cwd(), { prefix: "tabs-triage-race-cfg-" }).pipe(
            Layer.provideMerge(services),
          ),
        ),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
);

import { execFileSync } from "node:child_process";
import { mkdir, readdir, readFile, stat, symlink, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { DEFAULT_SERVER_SETTINGS, ServerSettingsPatch } from "@tabs/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import * as ServerConfig from "../config.ts";
import { makeGitCore } from "../git/Layers/GitCore.ts";
import { CheckoutCloneError, CheckoutCloner, makeCheckoutCloner } from "./CheckoutCloner.ts";
import * as GitVcsDriver from "./GitVcsDriver.ts";

const gitVersion =
  process.platform === "darwin"
    ? execFileSync("git", ["version"], { encoding: "utf8" }).match(/(\d+)\.(\d+)/u)
    : null;
const macWithSupportedGit =
  process.platform === "darwin" &&
  gitVersion !== null &&
  (Number(gitVersion[1]) > 2 || (Number(gitVersion[1]) === 2 && Number(gitVersion[2]) >= 42));

const test = it.runIf(macWithSupportedGit);
const services = Layer.mergeAll(
  NodeServices.layer,
  ServerConfig.layerTest(process.cwd(), { prefix: "tabs-fast-checkout-test-" }).pipe(
    Layer.provide(NodeServices.layer),
  ),
);

beforeEach(() => {
  vi.stubEnv("GIT_CONFIG_GLOBAL", "/dev/null");
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
  vi.stubEnv("GIT_ATTR_NOSYSTEM", "1");
});
afterEach(() => vi.unstubAllEnvs());

const makeFixture = Effect.gen(function* () {
  const { providerStatusCacheDir } = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "tabs-fast-checkout-fixture-" });
  const repo = join(root, "repo");
  const worktree = (name: string) => join(root, name);
  const cache = join(providerStatusCacheDir, "worktree-checkouts");

  yield* Effect.promise(() => mkdir(repo));
  let failClone = false;
  const clone = (yield* makeCheckoutCloner)!;
  const calls: { source: string; destination: string }[] = [];
  const driver = yield* GitVcsDriver.make.pipe(
    Effect.provideService(CheckoutCloner, (source, destination) => {
      calls.push({ source, destination });
      return clone(source, destination).pipe(
        Effect.andThen(
          failClone && destination.startsWith(root)
            ? Effect.fail(new CheckoutCloneError({ source, destination }))
            : Effect.void,
        ),
      );
    }),
  );
  const run = (cwd: string, ...args: string[]) =>
    driver
      .execute({ operation: "test.git", cwd, args })
      .pipe(Effect.map((result) => result.stdout));
  yield* run(repo, "init", "--initial-branch=main");
  yield* run(repo, "config", "user.email", "tabs@example.invalid");
  yield* run(repo, "config", "user.name", "Tabs Fixture");
  yield* Effect.promise(async () => {
    await mkdir(join(repo, "nested"));
    await writeFile(join(repo, "nested", "tracked"), "committed\n");
    await writeFile(join(repo, "script"), "#!/bin/sh\n", { mode: 0o755 });
    await symlink("nested/tracked", join(repo, "link"));
    await writeFile(join(repo, ".gitignore"), "ignored\n");
  });
  yield* run(repo, "add", ".");
  yield* run(repo, "commit", "-m", "initial");

  const create = (name: string, refName = "main", fastCheckout = true) =>
    driver.createWorktree(
      { cwd: repo, path: worktree(name), refName, newRefName: name },
      { fastCheckout, submodules: "none" },
    );
  const waitForSnapshot = Effect.promise(() =>
    vi.waitFor(
      async () => {
        const bucket = (await readdir(cache)).find((name) => /^[0-9a-f]{16}$/u.test(name));
        expect(bucket).toBeDefined();
        const entry = (await readdir(join(cache, bucket!))).find((name) =>
          /^[0-9a-f]{40}-[0-9a-f]{16}$/u.test(name),
        );
        expect(entry).toBeDefined();
        return join(cache, bucket!, entry!);
      },
      { timeout: 5_000 },
    ),
  );

  return {
    cache,
    repo,
    worktree,
    run,
    create,
    calls,
    driver,
    waitForSnapshot,
    failNextClones: () => {
      failClone = true;
    },
  };
});

const fixtureTest = <A, E>(
  use: (fixture: Effect.Success<typeof makeFixture>) => Effect.Effect<A, E>,
) =>
  Effect.runPromise(makeFixture.pipe(Effect.flatMap(use), Effect.scoped, Effect.provide(services)));

it("defaults fast checkout off and accepts both settings updates", () => {
  expect(DEFAULT_SERVER_SETTINGS.fastWorktreeCheckout).toBe(false);
  const decode = Schema.decodeUnknownSync(ServerSettingsPatch);
  expect(decode({ fastWorktreeCheckout: true }).fastWorktreeCheckout).toBe(true);
  expect(decode({ fastWorktreeCheckout: false }).fastWorktreeCheckout).toBe(false);
});

test("uses a private snapshot for exact and nearby trees, and deletes it when cleared", () =>
  fixtureTest(({ cache, repo, worktree, run, create, calls, driver, waitForSnapshot }) =>
    Effect.gen(function* () {
      yield* create("stock", "main", false);
      expect(calls).toHaveLength(0);

      yield* create("warm");
      yield* waitForSnapshot;
      // The private snapshot must not contain task edits, untracked files, or ignored files.
      yield* Effect.promise(async () => {
        await writeFile(join(worktree("warm"), "nested", "tracked"), "dirty\n");
        await writeFile(join(worktree("warm"), "ignored"), "local\n");
        await writeFile(join(worktree("warm"), "untracked"), "local\n");
      });
      yield* create("exact");
      expect(
        calls.some(({ destination }) => destination === join(worktree("exact"), "nested")),
      ).toBe(true);
      expect(yield* run(worktree("exact"), "status", "--porcelain")).toBe("");
      expect(yield* run(worktree("exact"), "branch", "--show-current")).toBe("exact\n");
      expect(yield* Effect.promise(() => readFile(join(worktree("exact"), "link"), "utf8"))).toBe(
        "committed\n",
      );
      expect(
        yield* Effect.promise(
          async () => (await stat(join(worktree("exact"), "script"))).mode & 0o111,
        ),
      ).toBe(0o111);

      yield* Effect.promise(() => writeFile(join(repo, "nested", "tracked"), "changed\n"));
      yield* run(repo, "commit", "-am", "edit");
      yield* create("near");
      expect(
        calls.some(({ destination }) => destination === join(worktree("near"), "nested")),
      ).toBe(true);
      expect(
        yield* Effect.promise(() => readFile(join(worktree("near"), "nested", "tracked"), "utf8")),
      ).toBe("changed\n");
      expect(yield* run(worktree("near"), "status", "--porcelain")).toBe("");

      yield* driver.setWorktreeCheckoutCacheEnabled(false);
      yield* create("stale-enabled-option");
      expect(
        yield* Effect.promise(() =>
          stat(cache).then(
            () => true,
            () => false,
          ),
        ),
      ).toBe(false);
    }),
  ));

test("rolls back a partial clone and preserves Git's branch tracking and single claim", () =>
  fixtureTest(({ repo, worktree, run, create, calls, driver, waitForSnapshot, failNextClones }) =>
    Effect.gen(function* () {
      yield* create("warm");
      yield* waitForSnapshot;
      yield* run(repo, "config", "branch.autoSetupMerge", "always");
      failNextClones();
      const claims: string[] = [];
      const target = worktree("retry");
      yield* driver.createWorktree(
        { cwd: repo, path: target, refName: "main", newRefName: "retry" },
        {
          fastCheckout: true,
          submodules: "none",
          progress: { onWorktreeClaimed: (path) => Effect.sync(() => void claims.push(path)) },
        },
      );
      expect(calls.some(({ destination }) => destination.startsWith(target + "/"))).toBe(true);
      expect(claims).toEqual([target]);
      expect(yield* run(target, "status", "--porcelain")).toBe("");
      expect(yield* run(target, "rev-parse", "--abbrev-ref", "@{upstream}")).toBe("main\n");
      expect(yield* run(repo, "worktree", "list", "--porcelain")).not.toContain("locked");
    }),
  ));

test("uses stock checkout for hooks and does not cache content produced by a smudge filter", () =>
  fixtureTest(({ repo, worktree, run, create, calls, waitForSnapshot }) =>
    Effect.gen(function* () {
      yield* create("warm");
      yield* waitForSnapshot;
      const hook = join(repo, ".git", "hooks", "post-checkout");
      yield* Effect.promise(() =>
        writeFile(hook, '#!/bin/sh\nprintf "called\\n" >> hook-ran\n', { mode: 0o755 }),
      );
      yield* create("hooked");
      expect(
        calls.some(({ destination }) => destination.startsWith(worktree("hooked") + "/")),
      ).toBe(false);
      expect(
        yield* Effect.promise(() => readFile(join(worktree("hooked"), "hook-ran"), "utf8")),
      ).toBe("called\n");
      yield* Effect.promise(() => unlink(hook));

      yield* run(repo, "config", "filter.fixture.smudge", "sed s/committed/smudged/");
      yield* Effect.promise(() =>
        writeFile(join(repo, ".gitattributes"), "nested/tracked filter=fixture\n"),
      );
      yield* run(repo, "add", ".gitattributes");
      yield* run(repo, "commit", "-m", "filter");
      for (const name of ["filtered-first", "filtered-again"]) {
        yield* create(name);
        expect(
          yield* Effect.promise(() => readFile(join(worktree(name), "nested", "tracked"), "utf8")),
        ).toBe("smudged\n");
        expect(calls.some(({ destination }) => destination.startsWith(worktree(name) + "/"))).toBe(
          false,
        );
      }
    }),
  ));

test("keeps sparse checkout on Git and shares the cache with compatibility checkout", () =>
  Effect.runPromise(
    makeFixture.pipe(
      Effect.flatMap(({ repo, worktree, run, create, calls, driver, waitForSnapshot }) =>
        Effect.gen(function* () {
          yield* create("warm");
          yield* waitForSnapshot;
          const legacyGit = yield* makeGitCore({
            worktreeCheckout: {
              checkout: driver.checkoutWorktree,
              enabled: Effect.succeed(true),
            },
          });
          const compatible = yield* legacyGit.createWorktree({
            cwd: repo,
            path: worktree("compatibility"),
            branch: "main",
            newBranch: "compatibility",
          });
          expect(compatible.worktree).toEqual({
            path: worktree("compatibility"),
            branch: "compatibility",
          });
          expect(
            calls.some(({ destination }) =>
              destination.startsWith(worktree("compatibility") + "/"),
            ),
          ).toBe(true);
          expect(yield* run(worktree("compatibility"), "status", "--porcelain")).toBe("");

          yield* run(repo, "sparse-checkout", "set", "--no-cone", "nested/tracked");
          yield* create("sparse");
          expect(
            calls.some(({ destination }) => destination.startsWith(worktree("sparse") + "/")),
          ).toBe(false);
          expect(yield* run(worktree("sparse"), "status", "--porcelain")).toBe("");
        }),
      ),
      Effect.scoped,
      Effect.provide(services),
    ),
  ));

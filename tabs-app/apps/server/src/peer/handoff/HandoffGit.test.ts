import * as fs from "node:fs/promises";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as VcsProcess from "../../vcs/VcsProcess.ts";
import * as HandoffGit from "./HandoffGit.ts";

const layer = HandoffGit.layer.pipe(
  Layer.provideMerge(VcsProcess.layer),
  Layer.provideMerge(NodeServices.layer),
);

const sh = (cwd: string, args: ReadonlyArray<string>) =>
  VcsProcess.VcsProcess.pipe(
    Effect.flatMap((processes) =>
      processes.run({
        operation: "HandoffGit.test",
        command: "git",
        cwd,
        args,
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: "Test",
          GIT_AUTHOR_EMAIL: "test@example.com",
          GIT_COMMITTER_NAME: "Test",
          GIT_COMMITTER_EMAIL: "test@example.com",
        },
      }),
    ),
    Effect.map((result) => result.stdout.trim()),
    Effect.orDie,
  );

/** `git status --porcelain`, sorted; untrimmed, since its first column is a space. */
const status = (cwd: string) =>
  VcsProcess.VcsProcess.pipe(
    Effect.flatMap((processes) =>
      processes.run({
        operation: "HandoffGit.test",
        command: "git",
        cwd,
        args: ["status", "--porcelain"],
      }),
    ),
    Effect.map((result) =>
      result.stdout
        .split("\n")
        .filter((line) => line !== "")
        .sort(),
    ),
    Effect.orDie,
  );

const repos = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "tabs-handoff-git-" });
  const origin = path.join(root, "origin.git");
  const seed = path.join(root, "seed");
  yield* fileSystem.makeDirectory(seed);
  yield* sh(root, ["init", "--quiet", "--bare", "--initial-branch=main", origin]);
  yield* sh(seed, ["init", "--quiet", "--initial-branch=main"]);
  yield* fileSystem.writeFileString(path.join(seed, "app.ts"), "export const version = 1;\n");
  yield* fileSystem.writeFileString(path.join(seed, "old.ts"), "export const gone = true;\n");
  yield* sh(seed, ["add", "."]);
  yield* sh(seed, ["commit", "--quiet", "-m", "start"]);
  yield* sh(seed, ["remote", "add", "origin", origin]);
  yield* sh(seed, ["push", "--quiet", "origin", "main"]);
  const laptop = path.join(root, "laptop");
  const box = path.join(root, "box");
  yield* sh(root, ["clone", "--quiet", origin, laptop]);
  yield* sh(root, ["clone", "--quiet", origin, box]);
  const outDir = path.join(root, "out");
  yield* fileSystem.makeDirectory(outDir);
  return { root, origin, laptop, box, outDir };
});

const workOnLaptop = (laptop: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* sh(laptop, ["checkout", "--quiet", "-b", "fix/login"]);
    yield* fileSystem.writeFileString(path.join(laptop, "app.ts"), "export const version = 2;\n");
    yield* sh(laptop, ["commit", "--quiet", "-am", "unpushed: bump version"]);
    yield* fileSystem.writeFileString(path.join(laptop, "app.ts"), "export const version = 3;\n");
    yield* fileSystem.remove(path.join(laptop, "old.ts"));
    yield* fileSystem.writeFileString(path.join(laptop, "new.ts"), "export const fresh = true;\n");
    yield* fileSystem.writeFileString(path.join(laptop, ".env"), "SECRET=1\n");
    yield* fileSystem.writeFileString(path.join(laptop, ".gitignore"), ".env\n");
    yield* sh(laptop, ["add", "new.ts"]);
  });

describe("HandoffGit", () => {
  const provideLayer = <A, E, R>(
    effect: Effect.Effect<
      A,
      E,
      R | HandoffGit.HandoffGit | VcsProcess.VcsProcess | FileSystem.FileSystem | Path.Path
    >,
  ) => Effect.scoped(effect).pipe(Effect.provide(layer));

  it.effect("carries an unpushed commit, edits, deletes, and new files cleanly", () =>
    provideLayer(
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const handoff = yield* HandoffGit.HandoffGit;
        const { laptop, box, outDir, root } = yield* repos;
        yield* workOnLaptop(laptop);
        const stagedBefore = yield* sh(laptop, ["diff", "--cached", "--name-only"]);

        assert.isTrue(yield* handoff.canPack(laptop));
        assert.isFalse(yield* handoff.canPack(outDir));
        const packed = yield* handoff.pack({ cwd: laptop, handoffId: "h1", outDir });
        assert.equal(packed.branch, "fix/login");
        assert.equal(yield* sh(laptop, ["diff", "--cached", "--name-only"]), stagedBefore);
        assert.equal(yield* sh(laptop, ["for-each-ref", "refs/t3code"]), "");

        const worktree = path.join(root, "box-worktree");
        const applied = yield* handoff.apply({
          repoRoot: box,
          worktreePath: worktree,
          handoffId: "h1",
          bundlePath: packed.bundlePath,
          branch: packed.branch,
          tip: packed.tip,
          snapshot: packed.snapshot,
        });
        assert.equal(applied.branch, "fix/login");
        assert.equal(yield* sh(worktree, ["rev-parse", "HEAD"]), packed.tip);
        assert.equal(yield* sh(worktree, ["log", "-1", "--format=%s"]), "unpushed: bump version");
        assert.equal(
          yield* fileSystem.readFileString(path.join(worktree, "app.ts")),
          "export const version = 3;\n",
        );
        assert.isFalse(yield* fileSystem.exists(path.join(worktree, "old.ts")));
        assert.equal(
          yield* fileSystem.readFileString(path.join(worktree, "new.ts")),
          "export const fresh = true;\n",
        );
        assert.deepEqual(yield* status(worktree), [
          " D old.ts",
          " M app.ts",
          "?? .gitignore",
          "A  new.ts",
        ]);
        assert.isFalse(yield* fileSystem.exists(path.join(worktree, ".env")));
        assert.equal(yield* sh(box, ["for-each-ref", "refs/t3code"]), "");
      }),
    ),
  );

  it.effect("preserves distinct staged vs working-tree edits for the same file", () =>
    provideLayer(
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const handoff = yield* HandoffGit.HandoffGit;
        const { laptop, box, outDir, root } = yield* repos;
        yield* sh(laptop, ["checkout", "--quiet", "-b", "split-index"]);
        yield* fileSystem.writeFileString(path.join(laptop, "app.ts"), "export const v = 2;\n");
        yield* sh(laptop, ["add", "app.ts"]);
        yield* fileSystem.writeFileString(path.join(laptop, "app.ts"), "export const v = 3;\n");

        const packed = yield* handoff.pack({ cwd: laptop, handoffId: "h-split", outDir });
        const worktree = path.join(root, "box-split");
        yield* handoff.apply({
          repoRoot: box,
          worktreePath: worktree,
          handoffId: "h-split",
          bundlePath: packed.bundlePath,
          branch: packed.branch,
          tip: packed.tip,
          snapshot: packed.snapshot,
        });
        assert.equal(yield* sh(worktree, ["show", ":app.ts"]), "export const v = 2;");
        assert.equal(
          yield* fileSystem.readFileString(path.join(worktree, "app.ts")),
          "export const v = 3;\n",
        );
        assert.deepEqual(yield* status(worktree), ["MM app.ts"]);
      }),
    ),
  );

  it.effect("refuses a branch that diverged on the destination without mutating it", () =>
    provideLayer(
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const handoff = yield* HandoffGit.HandoffGit;
        const { laptop, box, outDir, root } = yield* repos;
        yield* workOnLaptop(laptop);
        const packed = yield* handoff.pack({ cwd: laptop, handoffId: "h2", outDir });

        yield* sh(box, ["checkout", "--quiet", "-b", "fix/login"]);
        yield* fileSystem.writeFileString(path.join(box, "box.ts"), "export const mine = 1;\n");
        yield* sh(box, ["add", "."]);
        yield* sh(box, ["commit", "--quiet", "-m", "box-only work"]);
        yield* sh(box, ["checkout", "--quiet", "main"]);
        const boxBranch = yield* sh(box, ["rev-parse", "fix/login"]);
        const worktreesBefore = yield* sh(box, ["worktree", "list", "--porcelain"]);

        const refused = yield* handoff
          .apply({
            repoRoot: box,
            worktreePath: path.join(root, "box-worktree"),
            handoffId: "h2",
            bundlePath: packed.bundlePath,
            branch: packed.branch,
            tip: packed.tip,
            snapshot: packed.snapshot,
          })
          .pipe(Effect.flip);
        assert.equal(refused._tag, "HandoffBranchDivergedError");
        assert.equal(yield* sh(box, ["rev-parse", "fix/login"]), boxBranch);
        assert.equal(yield* sh(box, ["worktree", "list", "--porcelain"]), worktreesBefore);
        assert.isFalse(yield* fileSystem.exists(path.join(root, "box-worktree")));
      }),
    ),
  );

  it.effect("detaches moved work when the destination already has that branch checked out", () =>
    provideLayer(
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const handoff = yield* HandoffGit.HandoffGit;
        const { laptop, box, outDir, root } = yield* repos;
        yield* fileSystem.writeFileString(
          path.join(laptop, "app.ts"),
          "export const version = 2;\n",
        );
        yield* sh(laptop, ["commit", "--quiet", "-am", "unpushed: bump version"]);
        yield* fileSystem.writeFileString(
          path.join(laptop, "app.ts"),
          "export const version = 3;\n",
        );
        const packed = yield* handoff.pack({ cwd: laptop, handoffId: "h-main", outDir });
        assert.equal(packed.branch, "main");

        yield* fileSystem.writeFileString(path.join(box, "box.ts"), "export const mine = 1;\n");
        yield* sh(box, ["add", "."]);
        yield* sh(box, ["commit", "--quiet", "-m", "box-only work"]);
        const boxMain = yield* sh(box, ["rev-parse", "main"]);

        const worktree = path.join(root, "box-detached");
        const applied = yield* handoff.apply({
          repoRoot: box,
          worktreePath: worktree,
          handoffId: "h-main",
          bundlePath: packed.bundlePath,
          branch: packed.branch,
          tip: packed.tip,
          snapshot: packed.snapshot,
        });
        assert.isNull(applied.branch);
        assert.equal(yield* sh(worktree, ["rev-parse", "HEAD"]), packed.tip);
        assert.equal(yield* sh(worktree, ["branch", "--show-current"]), "");
        assert.equal(yield* sh(box, ["rev-parse", "main"]), boxMain);

        yield* applied.undo;
        assert.equal(yield* sh(box, ["rev-parse", "main"]), boxMain);
        assert.isFalse(yield* fileSystem.exists(worktree));
      }),
    ),
  );

  it.effect("carries subagent checkout work as prefixed branches and validates names", () =>
    provideLayer(
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const handoff = yield* HandoffGit.HandoffGit;
        const { laptop, box, outDir, root } = yield* repos;
        yield* workOnLaptop(laptop);

        const busy = path.join(root, "laptop-subagent");
        const idle = path.join(root, "laptop-idle");
        yield* sh(laptop, ["worktree", "add", "--quiet", "-b", "sub/bisect", busy, "main"]);
        yield* sh(laptop, ["worktree", "add", "--quiet", "--detach", idle, "main"]);
        yield* fileSystem.writeFileString(path.join(busy, "bisect.md"), "# first bad commit\n");
        yield* sh(busy, ["add", "bisect.md"]);
        yield* sh(busy, ["commit", "--quiet", "-m", "subagent: bisect notes"]);
        yield* fileSystem.writeFileString(path.join(busy, "scratch.txt"), "half done\n");

        const branch = "t3code/moved/hsub/1-sub-bisect";
        const packed = yield* handoff.pack({
          cwd: laptop,
          handoffId: "h-sub",
          outDir,
          extras: [
            { cwd: busy, branch },
            { cwd: idle, branch: "t3code/moved/hsub/2-idle" },
          ],
        });
        const [carried, nothing] = packed.extras;
        assert.isTrue(carried?.uncommitted);
        assert.isNull(nothing?.commit);

        const worktree = path.join(root, "box-sub-worktree");
        const applied = yield* handoff.apply({
          repoRoot: box,
          worktreePath: worktree,
          handoffId: "h-sub",
          bundlePath: packed.bundlePath,
          branch: packed.branch,
          tip: packed.tip,
          snapshot: packed.snapshot,
          extras: [{ branch, commit: carried!.commit! }],
        });
        assert.equal(yield* sh(box, ["show", `${branch}:scratch.txt`]), "half done");
        assert.equal(yield* sh(box, ["show", `${branch}:bisect.md`]), "# first bad commit");

        const refused = yield* Effect.flip(
          handoff.apply({
            repoRoot: box,
            worktreePath: path.join(root, "box-other"),
            handoffId: "h-sub",
            bundlePath: packed.bundlePath,
            branch: null,
            tip: packed.tip,
            snapshot: packed.snapshot,
            extras: [{ branch: "main", commit: carried!.commit! }],
          }),
        );
        assert.match(refused.message, /subagent work/);

        yield* applied.undo;
        assert.equal(yield* sh(box, ["branch", "--list", "t3code/moved/*"]), "");
      }),
    ),
  );

  it.effect("refuses unresolved merge conflicts and preserves unmerged state", () =>
    provideLayer(
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const handoff = yield* HandoffGit.HandoffGit;
        const { laptop, outDir } = yield* repos;
        const app = path.join(laptop, "app.ts");
        yield* sh(laptop, ["checkout", "-qb", "incoming"]);
        yield* fileSystem.writeFileString(app, "export const version = 2;\n");
        yield* sh(laptop, ["commit", "-qam", "incoming change"]);
        yield* sh(laptop, ["checkout", "-qb", "fix/login", "main"]);
        yield* fileSystem.writeFileString(app, "export const version = 3;\n");
        yield* sh(laptop, ["commit", "-qam", "local change"]);
        yield* Effect.exit(sh(laptop, ["merge", "-q", "incoming"]));
        const unmerged = yield* sh(laptop, ["ls-files", "--unmerged"]);
        assert.include(unmerged, "app.ts");

        const refused = yield* Effect.flip(
          handoff.pack({ cwd: laptop, handoffId: "unresolved-merge", outDir }),
        );
        assert.match(refused.message, /Resolve the merge conflicts in app\.ts/);
        assert.equal(yield* sh(laptop, ["ls-files", "--unmerged"]), unmerged);
      }),
    ),
  );

  it.effect("disables repository hooks during apply and undo, and cleans up refs", () =>
    provideLayer(
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const handoff = yield* HandoffGit.HandoffGit;
        const { laptop, box, outDir, root } = yield* repos;
        yield* workOnLaptop(laptop);
        const packed = yield* handoff.pack({ cwd: laptop, handoffId: "h-hooks", outDir });

        const hookMarker = path.join(root, "hook-ran.txt");
        const hooksDir = path.join(box, ".git", "hooks");
        yield* fileSystem.makeDirectory(hooksDir, { recursive: true });
        const script = `#!/bin/sh\necho ran >> ${JSON.stringify(hookMarker)}\n`;
        for (const name of ["post-checkout", "post-commit", "reference-transaction"]) {
          const hookFile = path.join(hooksDir, name);
          yield* fileSystem.writeFileString(hookFile, script);
          yield* Effect.promise(() => fs.chmod(hookFile, 0o755));
        }

        const worktree = path.join(root, "box-hooks-worktree");
        const applied = yield* handoff.apply({
          repoRoot: box,
          worktreePath: worktree,
          handoffId: "h-hooks",
          bundlePath: packed.bundlePath,
          branch: packed.branch,
          tip: packed.tip,
          snapshot: packed.snapshot,
        });
        yield* applied.undo;
        assert.isFalse(yield* fileSystem.exists(hookMarker));
        assert.equal(yield* sh(box, ["for-each-ref", "refs/t3code"]), "");
      }),
    ),
  );
});

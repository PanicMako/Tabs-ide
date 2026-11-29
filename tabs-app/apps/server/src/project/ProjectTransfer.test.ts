// @effect-diagnostics nodeBuiltinImport:off
import { execFileSync } from "node:child_process";
import * as Fs from "node:fs/promises";
import * as Path from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { EnvironmentId, GitCommandError, ProjectId, type Project } from "@tabs/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { describe, expect, it } from "vitest";

import * as WorkspaceEntries from "../workspace/WorkspaceEntries.ts";
import * as WorkspaceFileSystem from "../workspace/WorkspaceFileSystem.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import {
  isProjectTransferPath,
  makeProjectTransfer,
  projectTransferRemote,
} from "./ProjectTransfer.ts";

describe("project transfer", () => {
  it("accepts portable workspace paths and rejects escapes and Git metadata", () => {
    expect(isProjectTransferPath("config/private values.json")).toBe(true);
    for (const path of [
      "",
      "/etc/passwd",
      "../secret",
      "a/../secret",
      "C:/secret",
      "a\\secret",
      "a//secret",
      ".GiT/config",
      "a/GIT~1/config",
      "a/file:stream",
      "NUL.txt",
    ]) {
      expect(isProjectTransferPath(path), path).toBe(false);
    }
    expect(projectTransferRemote("https://user:secret@example.com/org/repo.git?token=secret")).toBe(
      "https://example.com/org/repo.git",
    );
    expect(projectTransferRemote("git@example.com:org/repo.git")).toBe(
      "git@example.com:org/repo.git",
    );
    expect(projectTransferRemote("file:///home/source/repo")).toBeNull();
  });

  it("reads only ignored files from the registered project and copies bytes without overwriting", async () => {
    const workspace = WorkspaceFileSystem.layer.pipe(
      Layer.provide(WorkspacePaths.layer),
      Layer.provide(Layer.mock(WorkspaceEntries.WorkspaceEntries)({ refresh: () => Effect.void })),
      Layer.provideMerge(NodeServices.layer),
    );
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const files = yield* WorkspaceFileSystem.WorkspaceFileSystem;
          const cwd = yield* fileSystem.makeTempDirectoryScoped();
          const sourceDirectory = Path.join(cwd, "source");
          const nestedWorkspace = Path.join(sourceDirectory, "packages", "app");
          const targetDirectory = Path.join(cwd, "target");
          const contents = Buffer.from([0, 254, 128, 60, 255]);
          yield* Effect.promise(async () => {
            await Fs.mkdir(nestedWorkspace, { recursive: true });
            await Fs.mkdir(targetDirectory);
            execFileSync("git", ["init", "-q", sourceDirectory]);
            await Fs.writeFile(Path.join(sourceDirectory, ".gitignore"), "*.local\n");
            await Fs.writeFile(Path.join(sourceDirectory, "sibling.local"), "private");
            await Fs.writeFile(Path.join(nestedWorkspace, "example.local"), contents);
            await Fs.writeFile(Path.join(nestedWorkspace, "tracked.local"), contents);
            await Fs.writeFile(Path.join(nestedWorkspace, "untracked.txt"), contents);
            execFileSync("git", ["-C", sourceDirectory, "add", "-f", "packages/app/tracked.local"]);
            execFileSync("git", [
              "-C",
              sourceDirectory,
              "remote",
              "add",
              "origin",
              "https://example.com/fork.git",
            ]);
            if (process.platform !== "win32") {
              await Fs.symlink("../../sibling.local", Path.join(nestedWorkspace, "link.local"));
              await Fs.symlink(sourceDirectory, Path.join(targetDirectory, "link"));
            }
          });
          const source = {
            environmentId: EnvironmentId.make("source"),
            projectId: ProjectId.make("source"),
          };
          const target = {
            environmentId: EnvironmentId.make("target"),
            projectId: ProjectId.make("target"),
          };
          const project = (id: ProjectId, workspaceRoot: string): Project => ({
            id,
            workspaceRoot,
            title: id,
            defaultModelSelection: null,
            scripts: [],
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
            deletedAt: null,
          });
          const projects = {
            getById: (id: ProjectId) =>
              Effect.succeed(
                id === source.projectId
                  ? Option.some(project(id, nestedWorkspace))
                  : id === target.projectId
                    ? Option.some(project(id, targetDirectory))
                    : Option.none(),
              ),
          };
          const repositories = {
            resolve: () =>
              Effect.succeed({
                rootPath: sourceDirectory,
                canonicalKey: "example.com/upstream",
                locator: {
                  source: "git-remote" as const,
                  remoteName: "upstream",
                  remoteUrl: "https://example.com/upstream.git",
                },
              }),
          };
          const git = {
            execute: ({
              cwd,
              args,
              operation,
              allowNonZeroExit,
            }: Parameters<import("../git/Services/GitCore.ts").GitCoreShape["execute"]>[0]) =>
              Effect.try({
                try: () => {
                  try {
                    const stdout = execFileSync("git", [...args], {
                      cwd,
                      encoding: "utf8",
                      stdio: ["ignore", "pipe", "pipe"],
                    });
                    return { code: 0, stdout, stderr: "" };
                  } catch (cause) {
                    if (!allowNonZeroExit) throw cause;
                    return { code: 1, stdout: "", stderr: "" };
                  }
                },
                catch: () =>
                  new GitCommandError({ cwd, operation, command: "git", detail: "Git failed." }),
              }),
          };
          const sourceTransfer = makeProjectTransfer(
            projects,
            repositories,
            git,
            files,
            Effect.succeed(source.environmentId),
          );
          const targetTransfer = makeProjectTransfer(
            projects,
            repositories,
            git,
            files,
            Effect.succeed(target.environmentId),
          );
          expect(yield* sourceTransfer.source(source)).toEqual({
            remoteUrl: "https://example.com/fork.git",
            repositorySubdirectory: "packages/app",
          });
          expect(yield* sourceTransfer.list({ ...source, query: "" })).toEqual({
            files: [{ path: "example.local", byteLength: contents.length }],
            truncated: false,
          });
          expect(yield* sourceTransfer.list({ ...source, query: "missing" })).toEqual({
            files: [],
            truncated: false,
          });
          for (const relativePath of [
            "tracked.local",
            "untracked.txt",
            "../../sibling.local",
            "link.local",
          ]) {
            const error = yield* sourceTransfer.read({ ...source, relativePath }).pipe(Effect.flip);
            expect(error._tag).toBe("ProjectTransferError");
          }
          const wrongEnvironment = yield* sourceTransfer
            .read({ ...source, environmentId: target.environmentId, relativePath: "example.local" })
            .pipe(Effect.flip);
          expect(wrongEnvironment.message).toMatch(/does not match/);
          const payload = yield* sourceTransfer.read({ ...source, relativePath: "example.local" });
          const write = {
            ...target,
            ...payload,
            workspaceRoot: targetDirectory,
            relativePath: "packages/app/example.local",
          };
          yield* targetTransfer.write(write);
          expect(
            yield* Effect.promise(() =>
              Fs.readFile(Path.join(targetDirectory, write.relativePath)),
            ),
          ).toEqual(contents);
          expect((yield* targetTransfer.write(write).pipe(Effect.flip)).message).toMatch(
            /Existing files/,
          );
          expect(
            (yield* targetTransfer
              .write({ ...write, workspaceRoot: sourceDirectory })
              .pipe(Effect.flip)).message,
          ).toMatch(/does not belong/);
          if (process.platform !== "win32") {
            expect(
              (yield* targetTransfer
                .write({ ...write, relativePath: "link/outside.local" })
                .pipe(Effect.flip)).message,
            ).toMatch(/Could not create/);
            expect(yield* Effect.promise(() => Fs.readdir(sourceDirectory))).not.toContain(
              "outside.local",
            );
          }
        }),
      ).pipe(Effect.provide(workspace)),
    );
  });
});

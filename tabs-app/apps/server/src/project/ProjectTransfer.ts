// @effect-diagnostics nodeBuiltinImport:off
import * as Fs from "node:fs/promises";
import * as Path from "node:path";

import {
  PROJECT_TRANSFER_LIST_LIMIT,
  PROJECT_TRANSFER_MAX_FILE_BYTES,
  ProjectTransferError,
  type ProjectIgnoredFilesInput,
  type ProjectTransferReadFileInput,
  type ProjectTransferSourceInput,
  type ProjectTransferWriteFileInput,
} from "@tabs/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type { GitCoreShape } from "../git/Services/GitCore.ts";
import type { WorkspaceFileSystem } from "../workspace/WorkspaceFileSystem.ts";
import type { ProjectService } from "./ProjectService.ts";
import type { RepositoryIdentityResolver } from "./RepositoryIdentityResolver.ts";

// Reject ambiguous Windows paths (including alternate streams and DOS aliases)
// even when the source uses POSIX, since the destination may run Windows.
const unsafeSegment = /^\.{1,2}$|^\.git$|~[0-9]+(?:\.|$)|[\\:<>|"*?\p{Cc}]|[ .]$|\uFFFD/iu;
const deviceName = /^(?:con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])(?: *\.| *$)/i;

export function isProjectTransferPath(path: string): boolean {
  return (
    path.length <= 4096 &&
    path === path.trim() &&
    path.split("/").every((part) => part && !unsafeSegment.test(part) && !deviceName.test(part))
  );
}

export function projectTransferRemote(input: string): string | null {
  if (/[\\\s\p{Cc}]/u.test(input) || input.startsWith("-")) return null;
  if (!input.includes("://")) {
    return /^(?:[\w.-]+@)?[\w.-]+:[^?#].*$/u.test(input) && !/^[a-z]:|[?#]/i.test(input)
      ? input
      : null;
  }
  const url = URL.parse(input);
  if (!url?.hostname || !["http:", "https:", "ssh:", "git:"].includes(url.protocol)) return null;
  if (url.protocol !== "ssh:") url.username = "";
  url.password = "";
  url.search = "";
  url.hash = "";
  return url.toString();
}

export function makeProjectTransfer(
  projects: Pick<ProjectService["Service"], "getById">,
  repositories: RepositoryIdentityResolver["Service"],
  git: Pick<GitCoreShape, "execute">,
  files: Pick<WorkspaceFileSystem["Service"], "readFile" | "writeFile">,
  currentEnvironmentId: Effect.Effect<ProjectTransferSourceInput["environmentId"]>,
) {
  const fail = (message: string) => new ProjectTransferError({ message });

  const workspaceRoot = Effect.fn("ProjectTransfer.workspaceRoot")(function* (
    input: ProjectTransferSourceInput,
  ) {
    if (input.environmentId !== (yield* currentEnvironmentId)) {
      return yield* fail("The connected environment does not match the selected environment.");
    }
    const project = yield* projects
      .getById(input.projectId)
      .pipe(Effect.mapError(() => fail("Could not look up the project on this environment.")));
    if (Option.isNone(project)) return yield* fail("This project is no longer available.");
    return project.value.workspaceRoot;
  });

  const ignoredPaths = (cwd: string, relativePath?: string) =>
    git
      .execute({
        operation: "ProjectTransfer.listIgnoredFiles",
        cwd,
        args: [
          "--literal-pathspecs",
          "ls-files",
          "--others",
          "--ignored",
          "--exclude-standard",
          "-z",
          "--",
          ...(relativePath === undefined ? [] : [relativePath]),
        ],
        timeoutMs: 10_000,
        maxOutputBytes: 8 * 1024 * 1024,
      })
      .pipe(
        Effect.map(({ stdout }) => stdout.split("\0").filter(isProjectTransferPath)),
        Effect.mapError(() =>
          fail(
            "Could not list Git-ignored files. Check the source repository or reduce the ignored tree.",
          ),
        ),
      );

  const source = Effect.fn("ProjectTransfer.source")(function* (input: ProjectTransferSourceInput) {
    const cwd = yield* workspaceRoot(input);
    const identity = yield* repositories.resolve(cwd, { refresh: true });
    if (!identity?.rootPath) return yield* fail("This project needs a Git remote to be cloned.");
    const origin = yield* git
      .execute({
        operation: "ProjectTransfer.origin",
        cwd,
        args: ["remote", "get-url", "origin"],
        allowNonZeroExit: true,
      })
      .pipe(Effect.mapError(() => fail("Could not resolve the source Git remote.")));
    const remoteUrl = projectTransferRemote(
      origin.code === 0 ? origin.stdout.trim() : identity.locator.remoteUrl,
    );
    if (!remoteUrl)
      return yield* fail("This project's Git remote cannot be used on another environment.");

    const realRelative = yield* Effect.tryPromise({
      try: async () => Path.relative(await Fs.realpath(identity.rootPath!), await Fs.realpath(cwd)),
      catch: () => fail("Could not locate the project inside its Git repository."),
    });
    const repositorySubdirectory = realRelative.split(Path.sep).join("/");
    if (repositorySubdirectory && !isProjectTransferPath(repositorySubdirectory)) {
      return yield* fail("The source project path cannot be recreated on another environment.");
    }
    return { remoteUrl, repositorySubdirectory };
  });

  const list = Effect.fn("ProjectTransfer.list")(function* (input: ProjectIgnoredFilesInput) {
    const cwd = yield* workspaceRoot(input);
    const query = input.query.trim().toLowerCase();
    const paths = (yield* ignoredPaths(cwd)).filter((path) => path.toLowerCase().includes(query));
    const root = yield* Effect.tryPromise({
      try: () => Fs.realpath(cwd),
      catch: () => fail("Could not locate the source workspace."),
    });
    const entries = yield* Effect.forEach(
      paths.slice(0, PROJECT_TRANSFER_LIST_LIMIT),
      (path) =>
        Effect.tryPromise(async () => {
          const absolutePath = Path.join(root, path);
          if ((await Fs.realpath(absolutePath)) !== absolutePath) return null;
          const stat = await Fs.lstat(absolutePath);
          return stat.isFile() ? { path, byteLength: stat.size } : null;
        }).pipe(Effect.orElseSucceed(() => null)),
      { concurrency: 8 },
    );
    return {
      files: entries.filter((entry) => entry !== null),
      truncated: paths.length > PROJECT_TRANSFER_LIST_LIMIT,
    };
  });

  const read = Effect.fn("ProjectTransfer.read")(function* (input: ProjectTransferReadFileInput) {
    const cwd = yield* workspaceRoot(input);
    if (
      !isProjectTransferPath(input.relativePath) ||
      !(yield* ignoredPaths(cwd, input.relativePath)).includes(input.relativePath)
    ) {
      return yield* fail("Only Git-ignored files in the source workspace can be copied.");
    }
    const result = yield* files
      .readFile(
        { cwd, relativePath: input.relativePath },
        {
          transferBinary: true,
        },
      )
      .pipe(
        Effect.mapError(() =>
          fail("Could not read the selected regular file inside the source workspace."),
        ),
      );
    if (result.truncated || result.byteLength > PROJECT_TRANSFER_MAX_FILE_BYTES) {
      return yield* fail("The selected file is larger than 1 MiB.");
    }
    return { base64: result.contents };
  });

  const write = Effect.fn("ProjectTransfer.write")(function* (
    input: ProjectTransferWriteFileInput,
  ) {
    const cwd = yield* workspaceRoot(input);
    if (cwd !== input.workspaceRoot || !isProjectTransferPath(input.relativePath)) {
      return yield* fail("The selected path does not belong to the destination project.");
    }
    const bytes = Buffer.from(input.base64, "base64");
    if (
      bytes.length > PROJECT_TRANSFER_MAX_FILE_BYTES ||
      bytes.toString("base64") !== input.base64
    ) {
      return yield* fail("The supplied file is invalid or larger than 1 MiB.");
    }
    return yield* files
      .writeFile(
        { cwd, relativePath: input.relativePath, contents: input.base64 },
        { transferBinary: true },
      )
      .pipe(
        Effect.mapError(() =>
          fail(
            "Could not create the file in the destination. Existing files and links are left in place.",
          ),
        ),
      );
  });

  return { source, list, read, write };
}

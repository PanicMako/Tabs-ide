import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";

import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";
import * as EffectAcpErrors from "effect-acp/errors";
import type * as EffectAcpSchema from "effect-acp/compat";

/**
 * Workspace file access requested through the ACP client `fs` capability.
 * The agent gates each write behind `session/request_permission`. Recheck
 * containment when serving the operation, including on the open file.
 */
const CLIENT_FILE_MAX_BYTES = 8 * 1024 * 1024;

function isInsideRoot(path: Path.Path, root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return (
    relative === "" ||
    (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
  );
}

// Resolve the nearest existing ancestor of a new file or an upload directory
// that has yet to be created. A dangling or unreadable link is never trusted.
const canonicalClientPath = Effect.fn("AntigravityClientFiles.canonicalClientPath")(function* (
  fileSystem: FileSystem.FileSystem,
  path: Path.Path,
  target: string,
) {
  let candidate = target;
  const missing: Array<string> = [];
  while (true) {
    const canonical = yield* fileSystem.realPath(candidate).pipe(Effect.option);
    if (canonical._tag === "Some") return path.join(canonical.value, ...missing);
    const exists = yield* fileSystem.readLink(candidate).pipe(
      Effect.as(true),
      Effect.catch(() => fileSystem.exists(candidate)),
      Effect.orElseSucceed(() => true),
    );
    const parent = path.dirname(candidate);
    if (exists || parent === candidate) {
      return yield* EffectAcpErrors.AcpRequestError.invalidParams(
        "The requested path cannot be verified inside the session workspace.",
      );
    }
    missing.unshift(path.basename(candidate));
    candidate = parent;
  }
});

const resolveClientFilePath = Effect.fn("AntigravityClientFiles.resolveClientFilePath")(
  function* (input: {
    readonly fileSystem: FileSystem.FileSystem;
    readonly path: Path.Path;
    readonly cwd?: string | null;
    readonly allowedRoots: ReadonlyArray<string>;
    readonly requestPath: string;
  }) {
    const { path } = input;
    const outside = EffectAcpErrors.AcpRequestError.invalidParams(
      `Path '${input.requestPath}' is outside the session workspace.`,
    );
    const resolved = path.isAbsolute(input.requestPath)
      ? path.resolve(input.requestPath)
      : input.cwd && path.isAbsolute(input.cwd)
        ? path.resolve(input.cwd, input.requestPath)
        : undefined;
    if (resolved === undefined) return yield* outside;
    const real = yield* canonicalClientPath(input.fileSystem, path, resolved);
    const roots = yield* Effect.forEach(input.allowedRoots, (root) =>
      input.fileSystem.realPath(root).pipe(Effect.orElseSucceed(() => root)),
    );
    if (!roots.some((root) => isInsideRoot(path, root, real))) {
      return yield* outside;
    }
    return real;
  },
);

export const readAntigravityClientTextFile = Effect.fn("AntigravityClientFiles.readTextFile")(
  function* (input: {
    readonly fileSystem: FileSystem.FileSystem;
    readonly path: Path.Path;
    readonly cwd?: string | null;
    readonly allowedRoots: ReadonlyArray<string>;
    readonly request: EffectAcpSchema.ReadTextFileRequest;
  }): Effect.fn.Return<EffectAcpSchema.ReadTextFileResponse, EffectAcpErrors.AcpError> {
    const filePath = yield* resolveClientFilePath({ ...input, requestPath: input.request.path });
    const roots = yield* Effect.forEach(input.allowedRoots, (root) =>
      input.fileSystem.realPath(root).pipe(Effect.orElseSucceed(() => root)),
    );
    const outside = EffectAcpErrors.AcpRequestError.invalidParams(
      `Path '${input.request.path}' is outside the session workspace.`,
    );

    const handle = yield* Effect.tryPromise({
      try: () =>
        NodeFSP.open(filePath, NodeFS.constants.O_RDONLY | (NodeFS.constants.O_NOFOLLOW ?? 0)),
      catch: () =>
        EffectAcpErrors.AcpRequestError.resourceNotFound(`File '${input.request.path}' not found.`),
    });

    const content = yield* Effect.acquireUseRelease(
      Effect.succeed(handle),
      (h) =>
        Effect.gen(function* () {
          const stat = yield* Effect.tryPromise({
            try: () => h.stat(),
            catch: () =>
              EffectAcpErrors.AcpRequestError.internalError(
                `Could not read '${input.request.path}'.`,
              ),
          });
          if (!stat.isFile() || stat.size > CLIENT_FILE_MAX_BYTES) {
            return yield* EffectAcpErrors.AcpRequestError.invalidParams(
              `File '${input.request.path}' is not a readable text file under ${CLIENT_FILE_MAX_BYTES} bytes.`,
            );
          }
          const reopenedPath = yield* input.fileSystem.realPath(filePath).pipe(Effect.option);
          if (
            reopenedPath._tag === "None" ||
            !roots.some((r) => isInsideRoot(input.path, r, reopenedPath.value))
          ) {
            return yield* outside;
          }
          const current = yield* Effect.tryPromise(() => NodeFSP.stat(reopenedPath.value)).pipe(
            Effect.option,
          );
          if (
            current._tag === "None" ||
            current.value.dev !== stat.dev ||
            current.value.ino !== stat.ino
          ) {
            return yield* outside;
          }
          const text = yield* Effect.tryPromise({
            try: () => h.readFile({ encoding: "utf-8" }),
            catch: () =>
              EffectAcpErrors.AcpRequestError.internalError(
                `Could not read '${input.request.path}'.`,
              ),
          });
          return text;
        }),
      (h) =>
        Effect.tryPromise({ try: () => h.close(), catch: () => undefined }).pipe(Effect.ignore),
    );

    const line = input.request.line ?? undefined;
    const limit = input.request.limit ?? undefined;
    if (line === undefined && limit === undefined) {
      return { content };
    }
    // ACP lines are 1-indexed. `limit` is a line count.
    const lines = content.split("\n");
    const start = Math.max(0, (line ?? 1) - 1);
    const end = limit === undefined ? lines.length : Math.min(lines.length, start + limit);
    return { content: lines.slice(start, end).join("\n") };
  },
);

export const writeAntigravityClientTextFile = Effect.fn("AntigravityClientFiles.writeTextFile")(
  function* (input: {
    readonly fileSystem: FileSystem.FileSystem;
    readonly path: Path.Path;
    readonly cwd?: string | null;
    readonly allowedRoots: ReadonlyArray<string>;
    readonly readOnlyRoot?: string;
    readonly request: EffectAcpSchema.WriteTextFileRequest;
  }): Effect.fn.Return<EffectAcpSchema.WriteTextFileResponse, EffectAcpErrors.AcpError> {
    const filePath = yield* resolveClientFilePath({ ...input, requestPath: input.request.path });
    const roots = yield* Effect.forEach(input.allowedRoots, (root) =>
      input.fileSystem.realPath(root).pipe(Effect.orElseSucceed(() => root)),
    );
    const outside = EffectAcpErrors.AcpRequestError.invalidParams(
      `Path '${input.request.path}' is outside the session workspace.`,
    );
    // Uploads may be nested in a broad checkout or reachable through a link.
    const readOnlyRoot = input.readOnlyRoot;
    const protectedPath =
      readOnlyRoot === undefined
        ? undefined
        : yield* canonicalClientPath(input.fileSystem, input.path, readOnlyRoot);
    const isProtected = (candidate: string) =>
      protectedPath !== undefined && isInsideRoot(input.path, protectedPath, candidate);
    if (isProtected(filePath)) return yield* outside;

    yield* input.fileSystem
      .makeDirectory(input.path.dirname(filePath), { recursive: true })
      .pipe(
        Effect.mapError(() =>
          EffectAcpErrors.AcpRequestError.internalError(`Could not write '${input.request.path}'.`),
        ),
      );

    const openFileSafely = async () => {
      try {
        const h = await NodeFSP.open(
          filePath,
          NodeFS.constants.O_WRONLY | (NodeFS.constants.O_NOFOLLOW ?? 0),
          0o666,
        );
        return { handle: h, created: false };
      } catch (err: any) {
        if (err?.code !== "ENOENT") {
          throw err;
        }
      }
      try {
        const h = await NodeFSP.open(
          filePath,
          NodeFS.constants.O_WRONLY |
            NodeFS.constants.O_CREAT |
            NodeFS.constants.O_EXCL |
            (NodeFS.constants.O_NOFOLLOW ?? 0),
          0o666,
        );
        return { handle: h, created: true };
      } catch (err: any) {
        if (err?.code === "EEXIST") {
          const h = await NodeFSP.open(
            filePath,
            NodeFS.constants.O_WRONLY | (NodeFS.constants.O_NOFOLLOW ?? 0),
            0o666,
          );
          return { handle: h, created: false };
        }
        throw err;
      }
    };

    yield* Effect.acquireUseRelease(
      Effect.tryPromise({
        try: openFileSafely,
        catch: () =>
          EffectAcpErrors.AcpRequestError.internalError(`Could not write '${input.request.path}'.`),
      }),
      ({ handle: h, created }) =>
        Effect.gen(function* () {
          const stat = yield* Effect.tryPromise({
            try: () => h.stat(),
            catch: () =>
              EffectAcpErrors.AcpRequestError.internalError(
                `Could not write '${input.request.path}'.`,
              ),
          });
          if (!stat.isFile() || stat.nlink !== 1) {
            return yield* outside;
          }
          const reopenedPath = yield* input.fileSystem.realPath(filePath).pipe(Effect.option);
          if (
            reopenedPath._tag === "None" ||
            isProtected(reopenedPath.value) ||
            !roots.some((r) => isInsideRoot(input.path, r, reopenedPath.value))
          ) {
            if (created) {
              yield* Effect.tryPromise(() => NodeFSP.unlink(filePath)).pipe(Effect.ignore);
            }
            return yield* outside;
          }
          const current = yield* Effect.tryPromise(() => NodeFSP.stat(reopenedPath.value)).pipe(
            Effect.option,
          );
          if (
            current._tag === "None" ||
            current.value.nlink !== 1 ||
            current.value.dev !== stat.dev ||
            current.value.ino !== stat.ino
          ) {
            if (created) {
              yield* Effect.tryPromise(() => NodeFSP.unlink(filePath)).pipe(Effect.ignore);
            }
            return yield* outside;
          }
          yield* Effect.tryPromise({
            try: async () => {
              if (!created) {
                await h.truncate(0);
              }
              await h.writeFile(input.request.content, "utf-8");
            },
            catch: () =>
              EffectAcpErrors.AcpRequestError.internalError(
                `Could not write '${input.request.path}'.`,
              ),
          });
        }),
      ({ handle: h }) =>
        Effect.tryPromise({ try: () => h.close(), catch: () => undefined }).pipe(Effect.ignore),
    );

    return {};
  },
);

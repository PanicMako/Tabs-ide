// Adapted under MIT. Copyright (c) 2026 T3 Tools Inc.
import * as path from "node:path";

import { GitCommandError } from "@tabs/contracts";
import { isNetworkPath, normalizeProjectPathForComparison } from "@tabs/shared/path";
import * as Cache from "effect/Cache";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";

import { ProjectStoreV2 } from "../orchestration-v2/ProjectStore.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { TaskFolders } from "../workspace/TaskFolders.ts";
import { listWorkspaceFolders } from "../workspace/WorkspaceFolders.ts";
import { GitWorkflowService } from "./GitWorkflowService.ts";

// Leave room for other users of Node's shared pool of filesystem workers.
const realPathPermits = Semaphore.makeUnsafe(2);
const probeConcurrency = 4;

function pathKey(folder: string): string {
  return normalizeProjectPathForComparison(
    isNetworkPath(folder) ? folder.replaceAll("/", "\\") : folder,
  );
}

function describeBusyCheckout(titles: ReadonlyArray<string>): string {
  const quoted = titles.slice(0, 2).map((title) => `'${title}'`);
  const names =
    titles.length > 2 ? `${quoted.join(", ")} and ${titles.length - 2} more` : quoted.join(" and ");
  return `${names} ${titles.length === 1 ? "is" : "are"} still working in this checkout. Wait for ${titles.length === 1 ? "it" : "them"} to finish, or use a worktree for a separate branch.`;
}

/** Changing the checked-out ref changes every active thread's files in that checkout. */
export const assertCheckoutIdle = Effect.fn("sharedCheckoutGuard.assertCheckoutIdle")(function* (
  operation: string,
  cwd: string,
) {
  const error = (detail: string) =>
    new GitCommandError({ operation, command: "git checkout", cwd, detail });
  const unavailable = () =>
    error("Could not check whether this checkout is in use. Refresh and try again.");
  const threadManagement = yield* ThreadManagementService;
  // Archiving does not stop a run. Keep an index failure distinct from an empty snapshot.
  const snapshot = yield* threadManagement
    .getShellSnapshot({ activityCandidatesOnly: true })
    .pipe(Effect.mapError(unavailable));
  const active = new Map(
    [...snapshot.threads, ...snapshot.archivedThreads]
      .filter((thread) => thread.deletedAt === null && (thread.activityRunStatus ?? null) !== null)
      .map((thread) => [thread.id, thread]),
  );
  if (active.size === 0) return;

  const fs = yield* FileSystem.FileSystem;
  const git = yield* GitWorkflowService;
  // Read the store directly so listing shells cannot schedule Git and favicon
  // probes before we exclude network paths.
  const projectStore = yield* ProjectStoreV2;
  const taskFolders = yield* TaskFolders;
  // UNC paths stay lexical. Resolving them can authenticate to an untrusted host on Windows.
  const realPaths = yield* Cache.make({
    capacity: 128,
    lookup: (folder: string) =>
      isNetworkPath(folder)
        ? Effect.succeed(folder)
        : realPathPermits
            .withPermits(1)(fs.realPath(folder))
            .pipe(Effect.orElseSucceed(() => folder)),
  });
  const resolve = (folder: string) => Cache.get(realPaths, folder);
  // A subdirectory shares the checkout's HEAD. A linked worktree has its own HEAD
  // even when both worktrees share the same Git object store.
  const heads = yield* Cache.make({
    capacity: 128,
    lookup: Effect.fnUntraced(function* (folder: string) {
      if (isNetworkPath(folder)) return null;
      const head = yield* git.headPath(folder);
      return head === null ? null : pathKey(yield* resolve(head));
    }),
  });
  const target = yield* resolve(cwd);
  const matches = Effect.fnUntraced(function* (folder: string) {
    if (pathKey(cwd) === pathKey(folder)) return true;
    if (isNetworkPath(target) || isNetworkPath(folder)) return false;
    const candidate = yield* resolve(folder);
    if (pathKey(target) === pathKey(candidate)) return true;
    const head = yield* Cache.get(heads, target);
    return head !== null && head === (yield* Cache.get(heads, candidate));
  });
  const matchesAny = (folders: ReadonlyArray<string>) =>
    Effect.findFirst(folders, matches).pipe(Effect.map(Option.isSome));

  // Only projects with a local run need probing. Threads in separate worktrees
  // cannot block the original project just because they share its project ID.
  const projectIds = [
    ...new Set(
      [...active.values()]
        .filter((thread) => thread.worktreePath === null)
        .map((thread) => thread.projectId),
    ),
  ];
  const projects =
    projectIds.length === 0
      ? []
      : yield* projectStore.listShells({ projectIds }).pipe(Effect.mapError(unavailable));
  const affected = yield* Effect.filter(
    projects,
    Effect.fnUntraced(function* ({ workspaceRoot, trackedFolders = [] }) {
      if (yield* matchesAny([workspaceRoot, ...trackedFolders.map((folder) => folder.path)]))
        return true;
      const root = yield* resolve(workspaceRoot);
      if (isNetworkPath(root) || isNetworkPath(target)) return false;
      const relative = path.relative(root, target);
      if (
        !relative ||
        relative === ".." ||
        relative.startsWith(`..${path.sep}`) ||
        path.isAbsolute(relative)
      )
        return false;
      // A new child repository can be visible before tracked folders refresh.
      const live = yield* listWorkspaceFolders(root).pipe(Effect.mapError(unavailable));
      return yield* matchesAny(live.folders.map((folder) => folder.path));
    }),
    { concurrency: probeConcurrency },
  );
  const affectedIds = new Set(affected.map((project) => project.id));
  const busy = yield* Effect.filter(
    active.values(),
    Effect.fnUntraced(function* ({ projectId, worktreePath }) {
      if (worktreePath === null) return affectedIds.has(projectId);
      if (yield* matches(worktreePath)) return true;
      // A task folder can group several sibling checkouts under one thread.
      const task = yield* taskFolders
        .findByPath(projectId, worktreePath)
        .pipe(Effect.mapError(unavailable));
      return (
        task !== null && (yield* matchesAny(task.repositories.map((repo) => repo.worktreePath)))
      );
    }),
    { concurrency: probeConcurrency },
  );
  if (busy.length > 0)
    return yield* error(describeBusyCheckout(busy.map((thread) => thread.title)));
});

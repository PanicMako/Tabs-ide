import * as Schema from "effect/Schema";

import { ProjectId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const WORKSPACE_FOLDERS_MAX = 128;
export const TASK_FOLDER_DEFAULT_REPOSITORIES_MAX = 8;

export const WorkspaceFolderState = Schema.Literals(["git", "plain", "missing"]);
export type WorkspaceFolderState = typeof WorkspaceFolderState.Type;

export const WorkspaceFolder = Schema.Struct({
  name: TrimmedNonEmptyString,
  path: TrimmedNonEmptyString,
  state: WorkspaceFolderState,
  discovered: Schema.optional(Schema.Boolean),
  worktreeEligible: Schema.optional(Schema.Boolean),
});
export type WorkspaceFolder = typeof WorkspaceFolder.Type;

export const WorkspaceListFoldersInput = Schema.Struct({
  projectId: ProjectId,
});
export type WorkspaceListFoldersInput = typeof WorkspaceListFoldersInput.Type;

export const WorkspaceListFoldersResult = Schema.Struct({
  projectIsRepository: Schema.optional(Schema.Boolean),
  declaresWorktreeLayout: Schema.optional(Schema.Boolean),
  folders: Schema.Array(WorkspaceFolder).check(Schema.isMaxLength(WORKSPACE_FOLDERS_MAX)),
});
export type WorkspaceListFoldersResult = typeof WorkspaceListFoldersResult.Type;

export const WorkspaceScanFoldersInput = Schema.Struct({
  workspaceRoot: TrimmedNonEmptyString,
});
export type WorkspaceScanFoldersInput = typeof WorkspaceScanFoldersInput.Type;

export const WorkspaceScannedFolder = Schema.Struct({
  path: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  isGitRepository: Schema.Boolean,
  source: Schema.Literals(["child", "code-workspace"]),
});
export type WorkspaceScannedFolder = typeof WorkspaceScannedFolder.Type;

export const WorkspaceScanFoldersResult = Schema.Struct({
  workspaceRoot: TrimmedNonEmptyString,
  isGitRepository: Schema.Boolean,
  codeWorkspaceFile: Schema.NullOr(TrimmedNonEmptyString),
  folders: Schema.Array(WorkspaceScannedFolder).check(Schema.isMaxLength(WORKSPACE_FOLDERS_MAX)),
});
export type WorkspaceScanFoldersResult = typeof WorkspaceScanFoldersResult.Type;

export class WorkspaceFoldersError extends Schema.TaggedError<WorkspaceFoldersError>()(
  "WorkspaceFoldersError",
  {
    operation: Schema.Literals(["list", "scan"]),
    detail: Schema.String,
  },
) {
  override get message(): string {
    return this.detail;
  }
}

export const WorkspaceTaskFolderInput = Schema.Struct({
  projectId: ProjectId,
  threadId: ThreadId,
});
export type WorkspaceTaskFolderInput = typeof WorkspaceTaskFolderInput.Type;

export const WorkspaceCreateTaskFolderInput = Schema.Struct({
  ...WorkspaceTaskFolderInput.fields,
  repositoryPaths: Schema.Array(TrimmedNonEmptyString).check(
    Schema.isMaxLength(WORKSPACE_FOLDERS_MAX),
  ),
  branch: TrimmedNonEmptyString,
  baseRef: Schema.optional(TrimmedNonEmptyString),
});
export type WorkspaceCreateTaskFolderInput = typeof WorkspaceCreateTaskFolderInput.Type;

export const WorkspaceAddTaskFolderRepositoryInput = Schema.Struct({
  ...WorkspaceTaskFolderInput.fields,
  repositoryPath: TrimmedNonEmptyString,
});
export type WorkspaceAddTaskFolderRepositoryInput =
  typeof WorkspaceAddTaskFolderRepositoryInput.Type;

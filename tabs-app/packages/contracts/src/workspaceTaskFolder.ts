import * as Schema from "effect/Schema";

import { ProjectId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { WORKSPACE_FOLDERS_MAX } from "./workspaceFolders.ts";

export const TaskFolderRepository = Schema.Struct({
  name: TrimmedNonEmptyString,
  repositoryPath: TrimmedNonEmptyString,
  worktreePath: TrimmedNonEmptyString,
  baseRef: TrimmedNonEmptyString,
});
export type TaskFolderRepository = typeof TaskFolderRepository.Type;

export const TaskFolder = Schema.Struct({
  root: TrimmedNonEmptyString,
  anchor: TrimmedNonEmptyString,
  projectId: ProjectId,
  threadId: ThreadId,
  projectRoot: TrimmedNonEmptyString,
  projectPath: TrimmedNonEmptyString,
  projectIsWorktree: Schema.Boolean,
  baseRef: Schema.optional(TrimmedNonEmptyString),
  branch: TrimmedNonEmptyString,
  repositories: Schema.Array(TaskFolderRepository).check(Schema.isMaxLength(WORKSPACE_FOLDERS_MAX)),
});
export type TaskFolder = typeof TaskFolder.Type;

export const WorktreeLayoutCommandKind = Schema.Literals(["create", "remove"]);
export type WorktreeLayoutCommandKind = typeof WorktreeLayoutCommandKind.Type;

const WorktreeLayoutCommandText = Schema.String.check(
  Schema.isNonEmpty(),
  Schema.isMaxLength(4096),
);

export const WorktreeLayout = Schema.Struct({
  create: WorktreeLayoutCommandText,
  remove: Schema.optional(WorktreeLayoutCommandText),
});

export const WorktreeLayoutCommand = Schema.Struct({
  kind: WorktreeLayoutCommandKind,
  command: WorktreeLayoutCommandText,
  approved: Schema.Boolean,
});
export type WorktreeLayoutCommand = typeof WorktreeLayoutCommand.Type;

export const WorkspaceLayoutCommandsInput = Schema.Struct({ projectId: ProjectId });
export type WorkspaceLayoutCommandsInput = typeof WorkspaceLayoutCommandsInput.Type;

export const WorkspaceLayoutCommandsResult = Schema.Struct({
  commands: Schema.Array(WorktreeLayoutCommand).check(Schema.isMaxLength(2)),
});
export type WorkspaceLayoutCommandsResult = typeof WorkspaceLayoutCommandsResult.Type;

export const WorkspaceApproveLayoutCommandsInput = Schema.Struct({
  projectId: ProjectId,
  approvals: Schema.Array(
    Schema.Struct({
      kind: WorktreeLayoutCommandKind,
      command: Schema.NullOr(WorktreeLayoutCommandText),
    }),
  ).check(Schema.isNonEmpty(), Schema.isMaxLength(2)),
});
export type WorkspaceApproveLayoutCommandsInput = typeof WorkspaceApproveLayoutCommandsInput.Type;

export class TaskFolderError extends Schema.TaggedError<TaskFolderError>()("TaskFolderError", {
  operation: Schema.Literals([
    "plan",
    "create",
    "add-repository",
    "read",
    "restore",
    "remove",
    "approve",
  ]),
  detail: Schema.String,
}) {
  override get message(): string {
    return this.detail;
  }
}

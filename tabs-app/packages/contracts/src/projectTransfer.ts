import * as Schema from "effect/Schema";

import { EnvironmentId, NonNegativeInt, ProjectId, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const PROJECT_TRANSFER_MAX_FILE_BYTES = 1024 * 1024;
export const PROJECT_TRANSFER_MAX_SELECTION = 20;
export const PROJECT_TRANSFER_LIST_LIMIT = 200;

export const ProjectTransferSourceInput = Schema.Struct({
  environmentId: EnvironmentId,
  projectId: ProjectId,
});
export type ProjectTransferSourceInput = typeof ProjectTransferSourceInput.Type;

export const ProjectTransferSource = Schema.Struct({
  remoteUrl: TrimmedNonEmptyString,
  repositorySubdirectory: Schema.String,
});
export type ProjectTransferSource = typeof ProjectTransferSource.Type;

export const ProjectIgnoredFile = Schema.Struct({
  path: TrimmedNonEmptyString,
  byteLength: NonNegativeInt,
});
export type ProjectIgnoredFile = typeof ProjectIgnoredFile.Type;

export const ProjectIgnoredFilesInput = Schema.Struct({
  ...ProjectTransferSourceInput.fields,
  query: Schema.String.check(Schema.isMaxLength(250)),
});
export type ProjectIgnoredFilesInput = typeof ProjectIgnoredFilesInput.Type;

export const ProjectIgnoredFilesResult = Schema.Struct({
  files: Schema.Array(ProjectIgnoredFile),
  truncated: Schema.Boolean,
});
export type ProjectIgnoredFilesResult = typeof ProjectIgnoredFilesResult.Type;

export const ProjectTransferReadFileInput = Schema.Struct({
  ...ProjectTransferSourceInput.fields,
  relativePath: TrimmedNonEmptyString.check(Schema.isMaxLength(4096)),
});
export type ProjectTransferReadFileInput = typeof ProjectTransferReadFileInput.Type;

export const ProjectTransferFile = Schema.Struct({
  base64: Schema.String.check(
    Schema.isMaxLength(Math.ceil(PROJECT_TRANSFER_MAX_FILE_BYTES / 3) * 4),
  ),
});
export type ProjectTransferFile = typeof ProjectTransferFile.Type;

export const ProjectTransferWriteFileInput = Schema.Struct({
  ...ProjectTransferReadFileInput.fields,
  ...ProjectTransferFile.fields,
  workspaceRoot: TrimmedNonEmptyString,
});
export type ProjectTransferWriteFileInput = typeof ProjectTransferWriteFileInput.Type;

export class ProjectTransferError extends Schema.TaggedError<ProjectTransferError>()(
  "ProjectTransferError",
  { message: TrimmedNonEmptyString },
) {}

import type { WorkspaceFolder } from "@tabs/contracts";
import { TASK_FOLDER_DEFAULT_REPOSITORIES_MAX } from "@tabs/contracts";
import { normalizeProjectPathForComparison } from "@tabs/shared/path";

export function resolveWorktreeRepositories(
  folders: ReadonlyArray<WorkspaceFolder> | undefined,
  projectRoot: string | undefined,
  chosen: ReadonlyArray<string> | undefined,
) {
  const root =
    projectRoot === undefined ? undefined : normalizeProjectPathForComparison(projectRoot);
  const choices = (folders ?? []).filter(
    (folder) =>
      folder.state === "git" &&
      folder.worktreeEligible !== false &&
      normalizeProjectPathForComparison(folder.path) !== root,
  );
  const needsChoice = chosen === undefined && choices.length > TASK_FOLDER_DEFAULT_REPOSITORIES_MAX;
  const selected =
    chosen === undefined
      ? needsChoice
        ? []
        : choices.map(({ path }) => path)
      : choices.filter(({ path }) => chosen.includes(path)).map(({ path }) => path);
  return { choices, selected, needsChoice };
}

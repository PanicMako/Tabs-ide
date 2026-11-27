import type { CheckpointDiffRepository } from "@tabs/contracts";

export function groupCheckpointFiles<T>(
  files: readonly T[],
  repositories: readonly CheckpointDiffRepository[] | undefined,
  pathOf: (file: T) => string,
) {
  const groups = (repositories ?? []).map((repository) => ({
    repository,
    files: [] as T[],
  }));
  const fallback = { repository: null, files: [] as T[] };
  for (const file of files) {
    const path = pathOf(file).replaceAll("\\", "/");
    let match: (typeof groups)[number] | undefined;
    for (const group of groups) {
      const prefix = group.repository.pathPrefix;
      if (
        (prefix === "" || path.startsWith(`${prefix}/`)) &&
        (!match || prefix.length > match.repository.pathPrefix.length)
      ) {
        match = group;
      }
    }
    (match ?? fallback).files.push(file);
  }
  return [
    ...groups.filter((group) => group.files.length > 0),
    ...(fallback.files.length ? [fallback] : []),
  ];
}

export function checkpointFileRelativePath(
  path: string,
  repository: CheckpointDiffRepository | null,
) {
  const prefix = repository?.pathPrefix;
  return prefix && path.startsWith(`${prefix}/`) ? path.slice(prefix.length + 1) : path;
}

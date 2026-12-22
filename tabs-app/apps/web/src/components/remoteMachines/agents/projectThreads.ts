/** The caller supplies one machine's visible threads in activity order. Older peers lack IDs. */
export function groupMachineThreads<T extends { readonly projectId?: string | undefined }>(
  threads: readonly T[],
): ReadonlyMap<T["projectId"], readonly T[]> {
  const groups = new Map<T["projectId"], T[]>();
  for (const thread of threads) {
    const rows = groups.get(thread.projectId);
    if (rows) rows.push(thread);
    else groups.set(thread.projectId, [thread]);
  }
  return groups;
}

/** Only number collisions among visible projects. Reordering, filtering, or a new
 * message must not swap the labels, and sharing a thread needn't reveal its path. */
export function labelSharedProjects<
  T extends { readonly projectId?: string | undefined; readonly projectTitle: string },
>(rows: readonly T[]): readonly T[] {
  const projects = new Map<string, Set<string>>();
  for (const { projectId, projectTitle } of rows) {
    if (!projectId) continue;
    const ids = projects.get(projectTitle);
    if (ids) ids.add(projectId);
    else projects.set(projectTitle, new Set([projectId]));
  }
  const labels = new Map<string, string>();
  for (const [title, ids] of projects) {
    if (ids.size > 1) {
      [...ids].sort().forEach((id, index) => labels.set(id, `${title} (${index + 1})`));
    }
  }
  if (!labels.size) return rows;
  return rows.map((row) => {
    const projectTitle = row.projectId && labels.get(row.projectId);
    return projectTitle ? { ...row, projectTitle } : row;
  });
}

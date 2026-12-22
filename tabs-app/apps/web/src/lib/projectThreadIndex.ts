import type { Thread } from "../types";

type ProjectGroups = Map<string, Thread[]>;
const indexes = new WeakMap<readonly Thread[], Map<string | undefined, ProjectGroups>>();
const empty: readonly Thread[] = [];

/** Each immutable read-model snapshot gets one index, shared by the project
 * strip, tool bar and sidebar. A project id is unique only on its machine. */
export function threadsForProject(
  threads: readonly Thread[] | undefined,
  environmentId: string | undefined,
  projectId: string,
): readonly Thread[] {
  if (!threads?.length) return empty;
  let environments = indexes.get(threads);
  if (!environments) {
    environments = new Map();
    for (const thread of threads) {
      let projects = environments.get(thread.environmentId);
      if (!projects) {
        projects = new Map();
        environments.set(thread.environmentId, projects);
      }
      const group = projects.get(thread.projectId);
      if (group) group.push(thread);
      else projects.set(thread.projectId, [thread]);
    }
    indexes.set(threads, environments);
  }
  return environments.get(environmentId)?.get(projectId) ?? empty;
}

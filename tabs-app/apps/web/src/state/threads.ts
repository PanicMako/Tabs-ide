import type { Thread, Project } from "../types";
import type { EnvironmentId, ThreadId } from "@tabs/contracts";
import { Atom } from "@tabs/client-runtime/state";

import { appAtomRegistry } from "./atomRegistry";
import { projectScopeAtom } from "./customerProfiles";
import { readModelStateAtom } from "./readModel";

// Keep the full transport snapshot intact. Split these inputs so incoming thread
// messages never rebuild a customer’s project list or trigger a tab sync.
const allProjectsAtom = Atom.map(readModelStateAtom, (state) => state.projects);
const allThreadsAtom = Atom.map(readModelStateAtom, (state) => state.threads);

export const threadsAtom = Atom.make((get): readonly Thread[] => {
  const threads = get(allThreadsAtom);
  const scope = get(projectScopeAtom);
  return scope.profile.machineIds === null
    ? threads
    : threads.filter((thread) => scope.allows(thread.environmentId, thread.projectId));
}).pipe(Atom.withLabel("tabs-threads"));

export const projectsAtom = Atom.make((get): readonly Project[] => {
  const projects = get(allProjectsAtom);
  const scope = get(projectScopeAtom);
  return scope.profile.machineIds === null
    ? projects
    : projects.filter((project) => scope.allows(project.environmentId, project.id));
}).pipe(Atom.withLabel("tabs-projects"));

export const threadsHydratedAtom = Atom.make(
  (get): boolean => get(readModelStateAtom).threadsHydrated,
).pipe(Atom.withLabel("tabs-threads-hydrated"));

export const threadByIdAtom = (threadId: string) =>
  Atom.make(
    (get): Thread | null => get(threadsAtom).find((thread) => thread.id === threadId) ?? null,
  ).pipe(Atom.withLabel(`tabs-thread-${threadId}`));

/** Wait for the shell stream to publish a newly created thread before routing to it. */
export function waitForThread(environmentId: EnvironmentId, threadId: ThreadId): Promise<boolean> {
  const present = () =>
    appAtomRegistry
      .get(threadsAtom)
      .some(
        (thread) =>
          thread.id === threadId &&
          (thread.environmentId === undefined || thread.environmentId === environmentId),
      );
  if (present()) return Promise.resolve(true);
  return new Promise((resolve) => {
    const finish = (value: boolean) => {
      unsubscribe();
      clearTimeout(timer);
      resolve(value);
    };
    const unsubscribe = appAtomRegistry.subscribe(threadsAtom, () => {
      if (present()) finish(true);
    });
    const timer = setTimeout(() => finish(present()), 8_000);
  });
}

export {
  isListedSettledThread,
  settledShelfFrontier,
  unloadedOlderSettledCount,
  wantedOlderSettledPages,
  olderSettledCountKey,
  type OlderSettled,
  type OlderSettledScope,
  type OlderSettledPages,
  type OlderSettledShelfEnvironment,
} from "@tabs/client-runtime/state/olderSettledThreads";

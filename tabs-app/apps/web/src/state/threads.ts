import type { Thread, Project } from "../types";
import type { EnvironmentId, ThreadId } from "@tabs/contracts";
import { Atom } from "@tabs/client-runtime/state";

import { appAtomRegistry } from "./atomRegistry";
import { readModelStateAtom } from "./readModel";

/** Atom selectors used by chat surfaces while the read-model transport is migrated. */
export const threadsAtom = Atom.make(
  (get): readonly Thread[] => get(readModelStateAtom).threads,
).pipe(Atom.withLabel("tabs-threads"));

export const projectsAtom = Atom.make(
  (get): readonly Project[] => get(readModelStateAtom).projects,
).pipe(Atom.withLabel("tabs-projects"));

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

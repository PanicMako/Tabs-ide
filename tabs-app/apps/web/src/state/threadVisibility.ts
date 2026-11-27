import { Atom } from "@tabs/client-runtime/state";

import { environmentTagPreferencesAtom } from "../connection/environmentApiRegistry";
import { hiddenThreadTags, threadTagVisibility } from "../lib/threadVisibility";
import { serverConfigAtom } from "./settings";
import { threadsAtom } from "./threads";

export const threadTagVisibilityAtom = Atom.make((get) => {
  const { primaryEnvironmentId, remoteTags } = get(environmentTagPreferencesAtom);
  const config = get(serverConfigAtom);
  const primaryTags = hiddenThreadTags(config?.settings);
  const threads = primaryTags.length > 0 || remoteTags.size > 0 ? get(threadsAtom) : [];
  return threadTagVisibility(
    threads,
    primaryEnvironmentId ?? config?.environment.environmentId ?? null,
    primaryTags,
    remoteTags,
  );
});

export const tagVisibleThreadsAtom = Atom.make((get) => {
  const threads = get(threadsAtom);
  const visibility = get(threadTagVisibilityAtom);
  return visibility.hasHiddenThreads
    ? threads.filter((thread) => !visibility.isHidden(thread))
    : threads;
});

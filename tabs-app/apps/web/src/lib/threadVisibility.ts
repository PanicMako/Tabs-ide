import type { ServerSettings } from "@tabs/contracts";

type TagVisibilitySettings = Pick<ServerSettings, "hideTaggedThreads" | "hiddenThreadTags">;

export interface ThreadTagVisibilityInput {
  readonly tags?: ReadonlyArray<string> | undefined;
  readonly environmentId?: string | undefined;
}

export interface ListThread extends ThreadTagVisibilityInput {
  readonly id: string;
  readonly parentThreadId?: string | null | undefined;
  readonly isSubagent?: boolean | undefined;
  readonly isSideChat?: boolean | undefined;
  readonly delegatedFrom?:
    | {
        readonly environmentId: string;
        readonly threadId: string;
      }
    | null
    | undefined;
}

export function hiddenThreadTags(settings: TagVisibilitySettings | null | undefined) {
  if (settings?.hideTaggedThreads !== true) return [];
  return (settings.hiddenThreadTags ?? []).map((tag) => tag.trim()).filter(Boolean);
}

function hasHiddenTag(thread: ThreadTagVisibilityInput, tags: ReadonlyArray<string>): boolean {
  return tags.some((tag) => thread.tags?.includes(tag) === true);
}

/** Older records without tags stay visible. Match saved tags by exact spelling and case. */
export function isThreadHiddenByTags(
  thread: ThreadTagVisibilityInput,
  fallbackSettings: TagVisibilitySettings | null | undefined,
  settingsForEnvironment?: (environmentId: string) => TagVisibilitySettings | null | undefined,
): boolean {
  const settings =
    thread.environmentId && settingsForEnvironment
      ? settingsForEnvironment(thread.environmentId)
      : fallbackSettings;
  return hasHiddenTag(thread, hiddenThreadTags(settings));
}

const allVisible = {
  hasHiddenThreads: false,
  isHidden: (_thread: ListThread) => false,
  allowsLinkedRow: (_id: string, _environmentId?: string | null) => true,
};

/** Resolve visibility before lists narrow the shell by project, lifecycle or search. */
export function threadTagVisibility(
  threads: ReadonlyArray<ListThread>,
  primaryEnvironmentId: string | null,
  primaryTags: ReadonlyArray<string>,
  remoteTags: ReadonlyMap<string, ReadonlyArray<string>>,
) {
  if (primaryTags.length === 0 && remoteTags.size === 0) return allVisible;

  const owner = (environmentId?: string | null) =>
    environmentId === undefined || environmentId === null || environmentId === "primary"
      ? primaryEnvironmentId
      : environmentId;
  const key = (id: string, environmentId?: string | null) =>
    JSON.stringify([owner(environmentId), id]);
  const byKey = new Map(threads.map((thread) => [key(thread.id, thread.environmentId), thread]));
  const hiddenByKey = new Map<string, boolean>();

  let hasHiddenThreads = false;
  for (const start of byKey.keys()) {
    if (hiddenByKey.has(start)) continue;
    let current = start;
    const path = new Set<string>();
    let hidden: boolean;
    for (;;) {
      const known = hiddenByKey.get(current);
      if (known !== undefined) {
        hidden = known;
        break;
      }
      const thread = byKey.get(current);
      // While tag filtering is active, an unloaded parent might have a hidden tag.
      if (thread === undefined) {
        hidden = true;
        break;
      }
      if (path.has(current)) {
        hidden = false;
        break;
      }
      path.add(current);
      const followsLocalParent = thread.isSubagent === true || thread.isSideChat === true;
      if (followsLocalParent && thread.parentThreadId != null) {
        current = key(thread.parentThreadId, thread.environmentId);
      } else if (thread.delegatedFrom) {
        current = key(thread.delegatedFrom.threadId, thread.delegatedFrom.environmentId);
      } else {
        const environmentId = owner(thread.environmentId);
        const tags =
          environmentId === null || environmentId === primaryEnvironmentId
            ? primaryTags
            : (remoteTags.get(environmentId) ?? []);
        hidden = hasHiddenTag(thread, tags);
        break;
      }
    }
    for (const visited of path) hiddenByKey.set(visited, hidden);
    hasHiddenThreads ||= hidden;
  }

  return {
    hasHiddenThreads,
    isHidden: (thread: ListThread) =>
      hiddenByKey.get(key(thread.id, thread.environmentId)) === true,
    // Linked result rows have no tags or lineage of their own.
    allowsLinkedRow: (id: string, environmentId?: string | null) =>
      hiddenByKey.get(key(id, environmentId)) === false,
  };
}

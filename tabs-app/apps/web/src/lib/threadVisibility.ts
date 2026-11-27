import type { ServerSettings } from "@tabs/contracts";
import { environmentConfig, isPrimaryEnvironment } from "../connection/environmentApiRegistry";

type TagVisibilitySettings = Pick<ServerSettings, "hideTaggedThreads" | "hiddenThreadTags">;

export interface ThreadTagVisibilityInput {
  readonly tags?: ReadonlyArray<string> | undefined;
  readonly environmentId?: string | undefined;
}

export function threadTagSettingsForEnvironment(
  environmentId: string,
  primary: TagVisibilitySettings,
): TagVisibilitySettings | undefined {
  return isPrimaryEnvironment(environmentId) ? primary : environmentConfig(environmentId)?.settings;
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
  if (settings?.hideTaggedThreads !== true) return false;
  return settings.hiddenThreadTags.some((tag) => thread.tags?.includes(tag.trim()) === true);
}

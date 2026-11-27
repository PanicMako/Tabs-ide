import type { ClientSettings } from "@tabs/contracts/settings";

export const LEGACY_WORKSPACE_DETAILS_STORAGE_KEY = "tabs:workspace-details:v1";

// These IDs are persisted in client settings.
export const WORKSPACE_DETAILS = [
  { id: "environment", label: "Environment and worktree", defaultVisible: true },
  { id: "openIn", label: "Open in editor", defaultVisible: true, legacyId: "editor" },
  { id: "scripts", label: "Project scripts", defaultVisible: true },
  { id: "branch", label: "Branch and pull request", defaultVisible: true },
  { id: "gitActions", label: "Git actions", defaultVisible: true, legacyId: "git-actions" },
  { id: "changes", label: "Changes", defaultVisible: true },
  { id: "servers", label: "Servers", defaultVisible: true },
  { id: "automations", label: "Automations", defaultVisible: true },
  { id: "lineage", label: "Lineage", defaultVisible: true },
  { id: "sideChats", label: "Side chats", defaultVisible: true },
  { id: "usage", label: "Usage limits", defaultVisible: false },
  { id: "context", label: "Context window", defaultVisible: false },
] as const;

type WorkspaceDetail = (typeof WORKSPACE_DETAILS)[number];
type WorkspaceDetailId = WorkspaceDetail["id"];
type WorkspaceDetailSettings = Pick<
  ClientSettings,
  "threadDetailsItems" | "threadDetailsUsageEnabled"
>;
type WorkspaceDetailItems = NonNullable<ClientSettings["threadDetailsItems"]>;
type WorkspaceDetailVisibility = Readonly<Record<WorkspaceDetailId, boolean>>;

export const RESET_WORKSPACE_DETAILS = {
  threadDetailsItems: {},
  threadDetailsUsageEnabled: false,
} satisfies WorkspaceDetailSettings;

function defaultVisible(item: WorkspaceDetail, settings: WorkspaceDetailSettings): boolean {
  if (item.id === "usage" || item.id === "context") return settings.threadDetailsUsageEnabled;
  return item.defaultVisible;
}

export function resolveWorkspaceDetailsVisibility(
  settings: WorkspaceDetailSettings,
): WorkspaceDetailVisibility {
  return Object.fromEntries(
    WORKSPACE_DETAILS.map((item) => [
      item.id,
      settings.threadDetailsItems?.[item.id] ?? defaultVisible(item, settings),
    ]),
  ) as WorkspaceDetailVisibility;
}

export function setWorkspaceDetailItem(
  settings: WorkspaceDetailSettings,
  item: WorkspaceDetail,
  visible: boolean,
): WorkspaceDetailItems {
  const { [item.id]: _previous, ...rest } = settings.threadDetailsItems ?? {};
  return visible === defaultVisible(item, settings) ? rest : { ...rest, [item.id]: visible };
}

export function isDefaultWorkspaceDetails(visibility: WorkspaceDetailVisibility): boolean {
  return WORKSPACE_DETAILS.every((item) => visibility[item.id] === item.defaultVisible);
}

/** The old Tabs card showed every existing item unless its ID was in the hidden array. */
export function migrateWorkspaceDetailItems(
  settings: WorkspaceDetailSettings,
  legacy: unknown,
): WorkspaceDetailItems | undefined {
  if (settings.threadDetailsItems !== undefined) return settings.threadDetailsItems;
  if (
    typeof legacy !== "object" ||
    legacy === null ||
    !("state" in legacy) ||
    typeof legacy.state !== "object" ||
    legacy.state === null ||
    !("hidden" in legacy.state) ||
    !Array.isArray(legacy.state.hidden)
  ) {
    return undefined;
  }
  const hidden = new Set<unknown>(legacy.state.hidden);
  const overrides: Record<string, boolean> = {};
  for (const item of WORKSPACE_DETAILS) {
    const legacyId = "legacyId" in item ? item.legacyId : item.id;
    const visible = !hidden.has(legacyId);
    if (visible !== defaultVisible(item, settings)) overrides[item.id] = visible;
  }
  return overrides;
}

import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { createMemoryStorage } from "~/lib/storage";

type AgentCommandLocation = "both" | "dock" | "agents";

interface WorkspaceAppearanceState {
  readonly showProjectTabIcons: boolean;
  readonly projectTabIconOverrides: Record<string, boolean>;
  readonly agentCommandLocation: AgentCommandLocation;
  setAgentCommandLocation: (location: AgentCommandLocation) => void;
  /**
   * "overlay": the Agents sidebar is hidden (no rail) and slides over the chat when the pointer
   * reaches the left edge. "docked": it sits beside the chat, collapsible to a rail.
   */
  readonly agentsSidebarMode: "docked" | "overlay";
  setAgentsSidebarMode: (mode: "docked" | "overlay") => void;
  setShowProjectTabIcons: (enabled: boolean) => void;
  toggleShowProjectTabIcons: () => void;
  setProjectTabIconOverride: (projectId: string, enabled: boolean | null) => void;
  isProjectTabIconVisible: (projectId?: string | null) => boolean;
}

export function projectIconIsVisible(
  state: Pick<WorkspaceAppearanceState, "showProjectTabIcons" | "projectTabIconOverrides">,
  projectId?: string | null,
): boolean {
  return (
    (projectId ? state.projectTabIconOverrides?.[projectId] : undefined) ??
    state.showProjectTabIcons
  );
}

const safeStorage = typeof localStorage !== "undefined" ? localStorage : createMemoryStorage();

export const useWorkspaceAppearanceStore = create<WorkspaceAppearanceState>()(
  persist(
    (set, get) => ({
      showProjectTabIcons: false,
      projectTabIconOverrides: {},
      agentCommandLocation: "both",
      setAgentCommandLocation: (agentCommandLocation) => set({ agentCommandLocation }),
      agentsSidebarMode: "docked",
      setAgentsSidebarMode: (agentsSidebarMode) => set({ agentsSidebarMode }),
      setShowProjectTabIcons: (showProjectTabIcons) => set({ showProjectTabIcons }),
      toggleShowProjectTabIcons: () =>
        set((state) => ({ showProjectTabIcons: !state.showProjectTabIcons })),
      setProjectTabIconOverride: (projectId: string, enabled: boolean | null) =>
        set((state) => {
          const overrides = { ...state.projectTabIconOverrides };
          if (enabled === null) {
            delete overrides[projectId];
          } else {
            overrides[projectId] = enabled;
          }
          return { projectTabIconOverrides: overrides };
        }),
      isProjectTabIconVisible: (projectId) => projectIconIsVisible(get(), projectId),
    }),
    {
      name: "tabs_workspace_appearance_v1",
      storage: createJSONStorage(() => safeStorage),
    },
  ),
);

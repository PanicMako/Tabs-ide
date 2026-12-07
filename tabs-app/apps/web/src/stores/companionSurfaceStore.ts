import type {
  DeviceComparisonViewRef,
  EnvironmentId,
  ScopedProjectRef,
  ThreadId,
} from "@tabs/contracts";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { createMemoryStorage } from "~/lib/storage";
import type { DesktopHtmlSource } from "../components/desktop/desktopBrowserLinks";
import type { RightPanelTab } from "./rightPanelStore";

export interface LinkedCompanionTarget {
  readonly viaEnvironmentId: EnvironmentId;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}

function linkedSurface(target: LinkedCompanionTarget): CompanionSurface {
  const { viaEnvironmentId, environmentId, threadId } = target;
  return {
    id: `linked:${JSON.stringify([viaEnvironmentId, environmentId, threadId])}`,
    kind: "linked",
    linkedThread: { viaEnvironmentId, environmentId, threadId },
  };
}

function isLinkedTarget(
  target: LinkedCompanionTarget | undefined,
): target is LinkedCompanionTarget {
  return [target?.viaEnvironmentId, target?.environmentId, target?.threadId].every(
    (id) => typeof id === "string" && id.trim() !== "",
  );
}

export interface CompanionSurface {
  id: string;
  kind: RightPanelTab;
  url?: string | undefined;
  profileId?: string | undefined;
  pageRef?: string | undefined;
  browserInstanceId?: string | undefined;
  /** Finder HTML is owned by the primary environment. Signed URLs never enter persistence. */
  desktopHtml?: DesktopHtmlSource;
  desktopScratchProject?: ScopedProjectRef;
  title?: string;
  selectedPath?: string | undefined;
  draftContents?: string | undefined;
  viewportWidth?: number;
  /** Device tabs: the simulator or emulator this tab watches. */
  hostId?: string;
  deviceId?: string;
  platform?: "ios" | "android";
  /** Read-only comparison outcome in the original thread. */
  deviceComparisonResult?: DeviceComparisonViewRef;
  /** Device tabs: shown in a window over the chat instead of inside the panel. */
  floating?: boolean;
  floatX?: number;
  floatY?: number;
  /** Side chat tabs: the hidden fork this tab shows. */
  sideChatThreadId?: string;
  linkedThread?: LinkedCompanionTarget;
}
export interface CompanionWorkspace {
  tabs: CompanionSurface[];
  activeId: string | null;
}
export const EMPTY_COMPANION_WORKSPACE: CompanionWorkspace = { tabs: [], activeId: null };
interface CompanionSurfaceState {
  workspaces: Record<string, CompanionWorkspace>;
  open: (
    scope: string,
    kind: Exclude<RightPanelTab, "linked">,
    initial?: Partial<Omit<CompanionSurface, "id" | "kind">>,
  ) => string;
  openLinkedThread: (scope: string, target: LinkedCompanionTarget) => void;
  activate: (scope: string, id: string) => void;
  moveBrowser: (sourceScope: string, destinationScope: string, id: string) => boolean;
  close: (scope: string, id: string) => void;
  update: (
    scope: string,
    id: string,
    changes: Partial<Omit<CompanionSurface, "id" | "kind">>,
  ) => void;
}
export const useCompanionSurfaceStore = create<CompanionSurfaceState>()(
  persist(
    (set, get) => ({
      workspaces: {},
      open: (scope, kind, initial) => {
        const workspace = get().workspaces[scope] ?? EMPTY_COMPANION_WORKSPACE;
        const existing =
          kind === "browser" || kind === "device" || kind === "sidechat"
            ? null
            : workspace.tabs.find((tab) => tab.kind === kind);
        const id = existing?.id ?? crypto.randomUUID();
        set((state) => ({
          workspaces: {
            ...state.workspaces,
            [scope]: {
              tabs: existing
                ? workspace.tabs.map((tab) => (tab.id === id ? { ...tab, ...initial } : tab))
                : [...workspace.tabs, { id, kind, ...initial }],
              activeId: id,
            },
          },
        }));
        return id;
      },
      openLinkedThread: (scope, target) => {
        if (!isLinkedTarget(target)) return;
        const tab = linkedSurface(target);
        set((state) => {
          const workspace = state.workspaces[scope] ?? EMPTY_COMPANION_WORKSPACE;
          if (workspace.activeId === tab.id) return state;
          return {
            workspaces: {
              ...state.workspaces,
              [scope]: {
                tabs: workspace.tabs.some((entry) => entry.id === tab.id)
                  ? workspace.tabs
                  : [...workspace.tabs, tab],
                activeId: tab.id,
              },
            },
          };
        });
      },
      activate: (scope, id) =>
        set((state) => {
          const workspace = state.workspaces[scope];
          if (!workspace?.tabs.some((tab) => tab.id === id)) return state;
          return { workspaces: { ...state.workspaces, [scope]: { ...workspace, activeId: id } } };
        }),
      moveBrowser: (sourceScope, destinationScope, id) => {
        let moved = false;
        set((state) => {
          const source = state.workspaces[sourceScope];
          const destination = state.workspaces[destinationScope] ?? EMPTY_COMPANION_WORKSPACE;
          const index = source?.tabs.findIndex((tab) => tab.id === id) ?? -1;
          const browser = source?.tabs[index];
          if (
            !source ||
            browser?.kind !== "browser" ||
            destination.tabs.some((tab) => tab.id === id)
          )
            return state;
          const remaining = source.tabs.filter((tab) => tab.id !== id);
          moved = true;
          return {
            workspaces: {
              ...state.workspaces,
              [sourceScope]: {
                tabs: remaining,
                activeId:
                  source.activeId === id
                    ? (remaining[Math.min(index, remaining.length - 1)]?.id ?? null)
                    : source.activeId,
              },
              [destinationScope]: {
                tabs: [...destination.tabs, browser],
                activeId: destination.activeId ?? id,
              },
            },
          };
        });
        return moved;
      },
      close: (scope, id) =>
        set((state) => {
          const workspace = state.workspaces[scope];
          if (!workspace) return state;
          const index = workspace.tabs.findIndex((tab) => tab.id === id);
          const tabs = workspace.tabs.filter((tab) => tab.id !== id);
          return {
            workspaces: {
              ...state.workspaces,
              [scope]: {
                tabs,
                activeId:
                  workspace.activeId === id
                    ? (tabs[Math.min(index, tabs.length - 1)]?.id ?? null)
                    : workspace.activeId,
              },
            },
          };
        }),
      update: (scope, id, changes) =>
        set((state) => {
          const workspace = state.workspaces[scope];
          if (!workspace) return state;
          const current = workspace.tabs.find((tab) => tab.id === id);
          if (
            !current ||
            current.kind === "linked" ||
            Object.entries(changes).every(
              ([key, value]) => current[key as keyof CompanionSurface] === value,
            )
          )
            return state;
          return {
            workspaces: {
              ...state.workspaces,
              [scope]: {
                ...workspace,
                tabs: workspace.tabs.map((tab) => (tab.id === id ? { ...tab, ...changes } : tab)),
              },
            },
          };
        }),
    }),
    {
      name: "tabs:companion-workspaces:v1",
      merge: (persisted, current) => {
        const workspaces = (persisted as Pick<CompanionSurfaceState, "workspaces"> | undefined)
          ?.workspaces;
        if (!workspaces) return current;
        return {
          ...current,
          workspaces: Object.fromEntries(
            Object.entries(workspaces).flatMap(([scope, workspace]) => {
              if (!workspace || !Array.isArray(workspace.tabs)) return [];
              const tabs = workspace.tabs.flatMap((tab) => {
                if (!tab || typeof tab !== "object") return [];
                if (tab.kind !== "linked") return [tab];
                return isLinkedTarget(tab.linkedThread) ? [linkedSurface(tab.linkedThread)] : [];
              });
              return [
                [
                  scope,
                  {
                    tabs,
                    activeId: tabs.some((tab) => tab.id === workspace.activeId)
                      ? workspace.activeId
                      : null,
                  },
                ] as const,
              ];
            }),
          ),
        };
      },
      storage: createJSONStorage(() =>
        typeof localStorage !== "undefined" ? localStorage : createMemoryStorage(),
      ),
    },
  ),
);

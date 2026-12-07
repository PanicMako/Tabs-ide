import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { createMemoryStorage } from "../../lib/storage";

export interface DockView {
  /** The terminal or preset in front. */
  selected: string | null;
  /** The presets sidebar is open (false: an icon rail). */
  services?: boolean;
  /** The fallback numbers for this project's open, unnamed terminals. */
  terminalNumbers?: Readonly<Record<string, number>> | undefined;
  /** Saved presets whose workspace tabs have been closed. */
  dismissedPresetTabs?: readonly string[] | undefined;
}
export const DEFAULT_DOCK_VIEW: DockView = {
  selected: null,
  services: true,
};
export const useDockState = create<{
  views: Record<string, DockView>;
  update: (scope: string, patch: Partial<DockView>) => void;
}>()(
  persist(
    (set) => ({
      views: {},
      update: (scope, patch) =>
        set((state) => ({
          views: {
            ...state.views,
            [scope]: { ...DEFAULT_DOCK_VIEW, ...state.views[scope], ...patch },
          },
        })),
    }),
    {
      name: "tabs:dock-layout:v1",
      version: 2,
      migrate: (persisted) => {
        const previous = (persisted ?? {}) as { views?: Record<string, DockView> };
        return {
          views: Object.fromEntries(
            Object.entries(previous.views ?? {}).map(([scope, view]) => [
              scope,
              { selected: view.selected ?? null, services: view.services ?? true },
            ]),
          ),
        };
      },
      storage: createJSONStorage(() =>
        typeof localStorage === "undefined" ? createMemoryStorage() : localStorage,
      ),
      partialize: (state) => ({ views: state.views }),
    },
  ),
);

import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { createMemoryStorage } from "../../lib/storage";
import { parseLayout, type LayoutNode } from "./dockLayout";

/** The pane arrangement and focused pane Clips shows for one project. */
export interface DockPaneLayout {
  tree: LayoutNode;
  focus: string | null;
}

/**
 * Pane arrangements per project scope. Stored trees are re-validated on the way in, so an old or
 * damaged entry falls back to the default (one pane) instead of breaking Dock.
 */
export const useDockPaneLayouts = create<{
  layouts: Record<string, DockPaneLayout>;
  set: (scope: string, layout: DockPaneLayout) => void;
}>()(
  persist(
    (set) => ({
      layouts: {},
      set: (scope, layout) => set((state) => ({ layouts: { ...state.layouts, [scope]: layout } })),
    }),
    {
      name: "tabs:dock-clips-layout:v1",
      version: 1,
      migrate: (persisted) => persisted as { layouts: Record<string, DockPaneLayout> },
      merge: (persisted, current) => {
        const stored = (persisted as { layouts?: Record<string, unknown> } | undefined)?.layouts;
        const layouts: Record<string, DockPaneLayout> = {};
        for (const [scope, entry] of Object.entries(stored ?? {})) {
          const record = entry as { tree?: unknown; focus?: unknown } | null;
          const tree = parseLayout(record?.tree);
          if (tree)
            layouts[scope] = {
              tree,
              focus: typeof record?.focus === "string" ? record.focus : null,
            };
        }
        return { ...current, layouts };
      },
      storage: createJSONStorage(() =>
        typeof localStorage === "undefined" ? createMemoryStorage() : localStorage,
      ),
      partialize: (state) => ({ layouts: state.layouts }),
    },
  ),
);

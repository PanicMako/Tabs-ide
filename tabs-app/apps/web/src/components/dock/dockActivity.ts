import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { createMemoryStorage } from "../../lib/storage";

/** Something that happened to a Dock command, kept so you can come back and see it. */
export interface DockActivityEvent {
  id: string;
  itemId: string;
  label: string;
  kind: "started" | "finished" | "failed" | "stopped" | "opened";
  at: number;
  exitCode?: number | null;
  /** For finished, failed and stopped runs: the command and the tail of its output. */
  command?: string;
  output?: string;
  durationMs?: number | null;
}

const ACTIVITY_LIMIT = 200;
/** Only the latest runs keep their output, so storage stays small. */
const RUNS_WITH_OUTPUT = 30;

function trimOutputs(events: DockActivityEvent[]) {
  let kept = 0;
  for (let index = events.length - 1; index >= 0; index--) {
    if (events[index]!.output === undefined) continue;
    if (++kept > RUNS_WITH_OUTPUT) {
      const { output: _dropped, ...rest } = events[index]!;
      events[index] = rest;
    }
  }
  return events;
}

export const useDockActivity = create<{
  /** Events per project scope, oldest first. */
  events: Record<string, DockActivityEvent[]>;
  /** When each project's Dock was last left, for "since you left". */
  lastVisit: Record<string, number>;
  record: (scope: string, events: Omit<DockActivityEvent, "id">[]) => void;
  leave: (scope: string, at: number) => void;
  clear: (scope: string) => void;
}>()(
  persist(
    (set) => ({
      events: {},
      lastVisit: {},
      record: (scope, events) =>
        set((state) => ({
          events: {
            ...state.events,
            [scope]: trimOutputs(
              [
                ...(state.events[scope] ?? []),
                ...events.map((event) => ({ ...event, id: `${event.at}-${crypto.randomUUID()}` })),
              ].slice(-ACTIVITY_LIMIT),
            ),
          },
        })),
      leave: (scope, at) => set((state) => ({ lastVisit: { ...state.lastVisit, [scope]: at } })),
      clear: (scope) => set((state) => ({ events: { ...state.events, [scope]: [] } })),
    }),
    {
      name: "tabs:dock-activity:v1",
      version: 1,
      storage: createJSONStorage(() =>
        typeof localStorage === "undefined" ? createMemoryStorage() : localStorage,
      ),
      partialize: (state) => ({ events: state.events, lastVisit: state.lastVisit }),
    },
  ),
);

import type { TourRect } from "./useTourTarget";
import type { TourTaskDefinition, TourTaskId } from "./tourCatalog";

export interface TourTask extends TourTaskDefinition {
  /** CSS selector of the real control this task points at, when it is on screen now. */
  readonly selector: string | null;
  /** The person has done it (opened the tool, opened a project...). */
  readonly done: boolean;
  /** Can be started right now (e.g. tools need an open project). */
  readonly available: boolean;
}

/**
 * Everything a Workspace Tour design needs. Built once by WorkspaceTourHost so every design
 * shares the same behaviour (opening tools, tracking progress) and differs only in how it
 * guides the person.
 */
export interface TourApi {
  /** Tasks in teaching order, filtered to what this install has. */
  readonly tasks: ReadonlyArray<TourTask>;
  readonly hasProject: boolean;
  /** Kind of the tool on screen, null in Settings or with no project. */
  readonly activeKind: string | null;
  readonly isSettings: boolean;
  /** Do the task for the person: open the tool, the folder picker, Themes... */
  readonly run: (id: TourTaskId) => void;
  readonly markDone: (id: TourTaskId) => void;
  /** End the tour for good (Settings → General → Workspace Tour restarts it). */
  readonly finish: () => void;
  readonly minimized: boolean;
  readonly setMinimized: (minimized: boolean) => void;
}

export type { TourRect };

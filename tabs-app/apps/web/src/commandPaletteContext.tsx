import { createContext, use, type ReactNode } from "react";
import type { IssueIntakeProject } from "./components/chat/IssueIntakeDialog";
import type { SearchOverlayMode } from "./components/CommandPalette.logic";

export interface WorkspaceProjectSourceActions {
  readonly openLocalProject: (initializeGit: boolean) => Promise<void>;
  readonly environmentId?: string | null;
  readonly openClonedProject: (cwd: string, environmentId: string | null) => Promise<void>;
}

type OpenAddProject = (workspace?: WorkspaceProjectSourceActions) => void;

const OpenAddProjectCommandPaletteContext = createContext<OpenAddProject | null>(null);
export const CommandPaletteOpenContext = createContext(false);
export const CommandPaletteFileSearchContext = createContext<(() => void) | undefined>(undefined);
export const CommandPaletteModeContext = createContext<((mode: SearchOverlayMode) => void) | null>(
  null,
);
export const IssueIntakeContext = createContext<((project: IssueIntakeProject) => void) | null>(
  null,
);

export function OpenAddProjectCommandPaletteProvider(props: {
  readonly children: ReactNode;
  readonly openAddProject: OpenAddProject;
}) {
  return (
    <OpenAddProjectCommandPaletteContext value={props.openAddProject}>
      {props.children}
    </OpenAddProjectCommandPaletteContext>
  );
}

export function useOpenAddProjectCommandPalette(): OpenAddProject {
  const openAddProject = use(OpenAddProjectCommandPaletteContext);
  if (!openAddProject) {
    throw new Error("Command palette actions must be used inside CommandPalette");
  }
  return openAddProject;
}

/** Read at event time so the chat tree does not subscribe to transient dialog state. */
export function isCommandPaletteOpen(): boolean {
  return (
    typeof document !== "undefined" && document.querySelector("[data-command-palette]") !== null
  );
}

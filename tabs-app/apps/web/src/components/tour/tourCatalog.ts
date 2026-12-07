import {
  Code2Icon,
  FolderOpenIcon,
  GitBranchIcon,
  GlobeIcon,
  MessageSquareTextIcon,
  PaletteIcon,
  PlusIcon,
  TerminalSquareIcon,
  type LucideIcon,
} from "lucide-react";

/**
 * The facts the Workspace Tour teaches, in the order a new person meets them: every newly
 * opened project starts in Agents, then Code. Opening a single file starts in Code instead,
 * so the checklist still lists finished steps in the order they really happened (see
 * WorkspaceTourHost).
 * Copy is written for someone who has never used an IDE with AI agents: plain words, one
 * idea per sentence, no internal names.
 */
export interface TourTaskDefinition {
  readonly id: TourTaskId;
  /** Project toolbar kind, when the task is "open this tool". */
  readonly toolKind?: string;
  /** Short noun, e.g. "Code". Used for labels on the window. */
  readonly name: string;
  /** Imperative to-do, e.g. "Open a project". */
  readonly title: string;
  /** One plain sentence: what it is for. */
  readonly blurb: string;
  /** One or two extra sentences for people who want more. */
  readonly detail: string;
  /** Label for the button that does it for you. */
  readonly action: string;
  readonly icon: LucideIcon;
  /** Needs an open project before it can be shown. */
  readonly needsProject: boolean;
}

export type TourTaskId =
  | "project"
  | "agents"
  | "code"
  | "server"
  | "git"
  | "browser"
  | "look"
  | "tabs";

export const TOUR_TASKS: ReadonlyArray<TourTaskDefinition> = [
  {
    id: "project",
    name: "Project",
    title: "Open a project",
    blurb: "A project is any folder on your computer. Tabs opens it with everything you need.",
    detail: "Pick an existing folder or start a new one. You can open more projects later.",
    action: "Choose a folder",
    icon: FolderOpenIcon,
    needsProject: false,
  },
  {
    id: "agents",
    toolKind: "agents",
    name: "Agents",
    title: "Ask an agent to build something",
    blurb: "Describe what you want in plain words. An AI agent writes and edits the code for you.",
    detail:
      "Start a thread, pick a model, and say “Hi”. Connect a provider in Settings when you’re ready.",
    action: "Open Agents",
    icon: MessageSquareTextIcon,
    needsProject: true,
  },
  {
    id: "code",
    toolKind: "code",
    name: "Code",
    title: "Look at the code",
    blurb: "A full code editor for reading and changing files yourself.",
    detail: "Browse files on the left. Press ⌘⇧P for every command the editor has.",
    action: "Open Code",
    icon: Code2Icon,
    needsProject: true,
  },
  {
    id: "server",
    toolKind: "server",
    name: "Dock",
    title: "Run your app",
    blurb: "Dock runs commands like npm run dev and keeps them going while you work.",
    detail: "Save the commands you run often as a preset, then start them with one click.",
    action: "Open Dock",
    icon: TerminalSquareIcon,
    needsProject: true,
  },
  {
    id: "browser",
    toolKind: "browser",
    name: "Browser",
    title: "See it in the browser",
    blurb: "Preview your running app, or any website, right next to your code.",
    detail: "Open localhost to check your work. Save sites you use often as their own tabs.",
    action: "Open Browser",
    icon: GlobeIcon,
    needsProject: true,
  },
  {
    id: "git",
    toolKind: "git",
    name: "Git",
    title: "Review what changed",
    blurb: "See every change before you keep it, then save it as a commit.",
    detail: "Works with GitHub too, so you can open pull requests without leaving Tabs.",
    action: "Open Git",
    icon: GitBranchIcon,
    needsProject: true,
  },
  {
    id: "look",
    name: "Themes",
    title: "Make it yours",
    blurb: "Choose a theme, font and accent so Tabs feels like your own space.",
    detail: "Everything else lives in Settings too: providers, shortcuts and Quick Actions.",
    action: "Open Themes",
    icon: PaletteIcon,
    needsProject: false,
  },
  {
    id: "tabs",
    name: "Project tabs",
    title: "Open a second project",
    blurb: "Each project gets its own tab at the top, like a browser. Switch any time.",
    detail: "Every tab keeps its own files, chats and running commands.",
    action: "Open a new tab",
    icon: PlusIcon,
    needsProject: true,
  },
];

export function tourTask(id: TourTaskId): TourTaskDefinition {
  return TOUR_TASKS.find((task) => task.id === id)!;
}

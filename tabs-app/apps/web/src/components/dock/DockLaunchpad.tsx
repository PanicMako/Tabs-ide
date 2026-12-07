import { PromptStart } from "./start/PromptStart";
import type { LaunchpadProps } from "./start/startShared";
import "./dock-workspace.css";

export type { LaunchpadProps } from "./start/startShared";

/**
 * Empty Dock: the one screen shown while a project has no presets and no terminals. A command
 * line with the project's scripts as completions. Every Dock design uses it.
 */
export function DockLaunchpad(props: LaunchpadProps) {
  return <PromptStart {...props} />;
}

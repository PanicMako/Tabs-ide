import type { DockProblem } from "./dockProblems";

export const errorsOf = (problems: readonly DockProblem[]) =>
  problems.filter((problem) => problem.severity === "error");

export const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

/** "32m", "2h 05m", "40s": how long something has been going, in a few characters. */
export function formatSince(ms: number) {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
}

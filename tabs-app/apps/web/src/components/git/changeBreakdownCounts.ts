import type { GitStatusResult, PullRequestChangeBreakdown } from "@tabs/contracts";
import { summarizeChangedFiles } from "@tabs/shared/changedFileKind";

export type ChangeBreakdown = NonNullable<PullRequestChangeBreakdown>;
export type LineCounts = { additions: number; deletions: number };
type ReportedLineCounts = {
  additions?: number | undefined;
  deletions?: number | undefined;
};
type ChangedFileCounts = LineCounts & { path: string };
export type WorkingTreeLineCounts = GitStatusResult["workingTree"];

export function summarizeLineChanges(files: ReadonlyArray<ChangedFileCounts>) {
  const breakdown = summarizeChangedFiles(files);
  const total = { additions: 0, deletions: 0 };
  for (const counts of Object.values(breakdown)) {
    total.additions += counts.additions;
    total.deletions += counts.deletions;
  }
  return { ...total, breakdown };
}

export function resolveWorkingTreeChangeBreakdown(
  workingTree: WorkingTreeLineCounts,
): ChangeBreakdown | undefined {
  if (!workingTree.files?.length || !(workingTree.insertions || workingTree.deletions)) {
    return undefined;
  }
  const { breakdown, additions, deletions } = summarizeLineChanges(
    workingTree.files.map(({ path, insertions, deletions }) => ({
      path,
      additions: insertions,
      deletions,
    })),
  );
  return additions === workingTree.insertions && deletions === workingTree.deletions
    ? breakdown
    : undefined;
}

export function resolvePullRequestLineCounts(
  files: ReadonlyArray<ChangedFileCounts> | undefined,
  changedFiles: number | undefined,
  reported: ReportedLineCounts,
): ReportedLineCounts & { breakdown?: ChangeBreakdown } {
  // Detail providers can cap the file list independently of the individual patches.
  if (!files || (changedFiles !== undefined && files.length !== changedFiles)) return reported;
  if (
    changedFiles === undefined &&
    (reported.additions === undefined || reported.deletions === undefined)
  ) {
    return reported;
  }

  const { breakdown, ...total } = summarizeLineChanges(files);
  if (
    (reported.additions !== undefined && total.additions !== reported.additions) ||
    (reported.deletions !== undefined && total.deletions !== reported.deletions)
  ) {
    return reported;
  }
  return total.additions || total.deletions ? { ...total, breakdown } : total;
}

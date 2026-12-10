import type { GitDiffFileStat } from "@tabs/contracts";

// Git's -z format preserves tabs, newlines and the separate source path of a rename.
export function parseDiffNumstat(stdout: string): GitDiffFileStat[] {
  const fields = stdout.split("\0");
  const files: GitDiffFileStat[] = [];
  for (let index = 0; index < fields.length; index++) {
    const record = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(fields[index]!);
    if (!record) continue;
    const previousPath = record[3] === "" ? fields[++index] : null;
    const path = previousPath !== null ? fields[++index] : record[3];
    if (!path || previousPath === undefined) continue;
    files.push({
      path,
      previousPath,
      additions: record[1] === "-" ? 0 : Number(record[1]),
      deletions: record[2] === "-" ? 0 : Number(record[2]),
    });
  }
  return files;
}

export function literalDiffPathArguments(file: { path: string; previousPath: string | null }) {
  return [file.path, ...(file.previousPath === null ? [] : [file.previousPath])].map(
    (path) => `:(top,literal)${path}`,
  );
}

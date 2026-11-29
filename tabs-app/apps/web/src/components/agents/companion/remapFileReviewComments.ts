import { buildFileReviewComment, type ReviewCommentContext } from "~/reviewCommentContext";

function lineStarts(contents: string): number[] {
  const result = [0];
  for (let index = contents.indexOf("\n"); index >= 0; index = contents.indexOf("\n", index + 1)) {
    result.push(index + 1);
  }
  return result;
}

function lineAtOffset(starts: readonly number[], offset: number): number {
  let lower = 0;
  let upper = starts.length;
  while (upper - lower > 1) {
    const middle = Math.floor((lower + upper) / 2);
    if (starts[middle]! <= offset) lower = middle;
    else upper = middle;
  }
  return lower + 1;
}

/** Remap comments attached to the old text, keeping deleted selections as snapshots. */
export function fileReviewCommentRemapper(
  path: string,
  previousContents: string,
  nextContents: string,
  caret: number,
): (comment: ReviewCommentContext) => ReviewCommentContext {
  const before = previousContents.replace(/\r\n?/g, "\n");
  const after = nextContents.replace(/\r\n?/g, "\n");
  if (before === after) return (comment) => comment;

  const delta = after.length - before.length;
  const shortestLength = Math.min(before.length, after.length);
  let prefix = 0;
  while (prefix < shortestLength && before[prefix] === after[prefix]) prefix++;

  // The caret disambiguates a single insertion/deletion among repeated characters.
  const probableStart = caret - Math.max(0, delta);
  const useCaret =
    delta !== 0 &&
    probableStart >= 0 &&
    probableStart <= prefix &&
    before.slice(probableStart + Math.max(0, -delta)) ===
      after.slice(probableStart + Math.max(0, delta));
  const editStart = useCaret ? probableStart : prefix;
  let suffix = 0;
  while (
    suffix < shortestLength - editStart &&
    before[before.length - suffix - 1] === after[after.length - suffix - 1]
  ) {
    suffix++;
  }
  const oldEditEnd = before.length - suffix;
  const newEditEnd = after.length - suffix;
  const previousLines = lineStarts(before);
  const nextLines = lineStarts(after);
  const sectionId = `file:${path}`;

  return (comment) => {
    if (comment.sectionId !== sectionId) return comment;
    const start = previousLines[comment.startIndex];
    if (start === undefined || previousLines[comment.endIndex] === undefined) return comment;
    const nextLine = previousLines[comment.endIndex + 1];
    const end = nextLine === undefined ? before.length : nextLine - 1;
    if (before.slice(start, end) !== comment.diff.replace(/\r\n?/g, "\n")) return comment;
    if (newEditEnd === editStart && editStart <= start && oldEditEnd >= end) return comment;

    const movedStart = start >= oldEditEnd ? start + delta : start >= editStart ? editStart : start;
    const movedEnd = end <= editStart ? end : end >= oldEditEnd ? end + delta : newEditEnd;
    const startLine = lineAtOffset(nextLines, movedStart);
    const endLine = lineAtOffset(nextLines, Math.max(movedStart, movedEnd));
    const next = buildFileReviewComment({
      id: comment.id,
      filePath: comment.filePath,
      startLine,
      endLine,
      text: comment.text,
      contents: after,
    });
    return next.startIndex === comment.startIndex &&
      next.endIndex === comment.endIndex &&
      next.diff === comment.diff
      ? comment
      : { ...next, sectionTitle: comment.sectionTitle };
  };
}

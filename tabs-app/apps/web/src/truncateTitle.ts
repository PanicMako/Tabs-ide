import { composerThreadReferences } from "@tabs/shared/threadReference";

const DEFAULT_TITLE_LENGTH = 50;
const ELLIPSIS = "...";

function threadReferenceLabels(text: string): string {
  if (!text.includes("](</")) return text;
  let result = "";
  let previousEnd = 0;
  for (const reference of composerThreadReferences(text)) {
    result += text.slice(previousEnd, reference.start) + reference.title;
    previousEnd = reference.end;
  }
  return result + text.slice(previousEnd);
}

export function truncateTitle(text: string, maxLength = DEFAULT_TITLE_LENGTH): string {
  const trimmed = threadReferenceLabels(text).trim();
  if (trimmed.length <= maxLength) {
    return trimmed;
  }
  return `${trimmed.slice(0, maxLength)}${ELLIPSIS}`;
}

export function formatSavedThreadTitle(title: string): string {
  // Older clients could cut a copied conversation link in the middle of its route.
  const legacyTitle =
    title.length === DEFAULT_TITLE_LENGTH + ELLIPSIS.length
      ? title.replace(/\[([^[\]\r\n]+)\]\(<\/[0-9a-f]{8}-[0-9a-f-]*(?:\/[0-9a-f-]*)?\.\.\.$/i, "$1")
      : title;
  return threadReferenceLabels(legacyTitle);
}

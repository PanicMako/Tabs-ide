/**
 * Window names may include document text. Keep both ends of long names so a
 * filename or account suffix remains visible. Use this only for presentation.
 * Native window review and stale checks need the original, unmodified choice.
 */
export function nativeWindowLabel(text: string, limit = 256): string {
  const tail = Math.floor(limit / 3);
  const bounded =
    text.length > limit ? text.slice(0, limit - tail - 1) + "…" + text.slice(-tail) : text;
  return bounded
    .replace(/[\p{Bidi_Control}\p{Cs}\u200b\u2060\ufeff]/gu, "")
    .replace(/[\p{Cc}\s]+/gu, " ")
    .trim()
    .normalize("NFC");
}

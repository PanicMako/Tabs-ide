/** Local addresses a command announced in its output ("Local: http://localhost:5173/"). */
const URL_PATTERN =
  /\bhttps?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]|[\w-]+\.localhost)(?::\d{2,5})?(?:\/[^\s"'<>)\]]*)?/gi;

export function findDockUrls(text: string | undefined, limit = 4): string[] {
  if (!text) return [];
  const found: string[] = [];
  // Newest announcements win: a restarted server may move ports.
  const matches = [...text.matchAll(URL_PATTERN)].map((match) =>
    match[0].replace(/0\.0\.0\.0/, "localhost").replace(/[.,;:]+$/, ""),
  );
  for (let index = matches.length - 1; index >= 0 && found.length < limit; index--) {
    let url = matches[index]!.replace(/\/$/, "");
    // A request log line names a route; what you open is the server itself.
    try {
      const parsed = new URL(url);
      if (
        parsed.pathname.split("/").filter(Boolean).length > 0 &&
        !/\.html?$/.test(parsed.pathname)
      )
        url = parsed.origin;
    } catch {
      continue;
    }
    if (!found.includes(url)) found.push(url);
  }
  return found;
}

/** "http://localhost:5173" → "localhost:5173". */
export function shortDockUrl(url: string) {
  return url.replace(/^https?:\/\//, "").replace(/\/$/, "");
}

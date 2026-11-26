// Inline elements and syntax-highlighted tokens belong to the same search segment.
export const CHAT_FIND_BLOCK_TAGS = new Set([
  "address",
  "article",
  "aside",
  "blockquote",
  "br",
  "dd",
  "details",
  "div",
  "dl",
  "dt",
  "figcaption",
  "figure",
  "footer",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "header",
  "hr",
  "li",
  "main",
  "nav",
  "ol",
  "p",
  "pre",
  "section",
  "summary",
  "table",
  "tbody",
  "td",
  "th",
  "thead",
  "tr",
  "ul",
]);

function foldSearchCase(text: string): string {
  // Fold Turkish dotted I without growing the result, so offsets still index the original text.
  return text
    .replaceAll("İ", "i")
    .toLowerCase()
    .replaceAll("ς", "σ")
    .replace(/[‘’]/g, "'");
}

export function* chatFindOffsets(text: string, query: string): Iterable<number> {
  if (text.length === 0 || query.length === 0) return;
  const source = foldSearchCase(text);
  const needle = foldSearchCase(query);
  for (let start = 0; ; ) {
    const offset = source.indexOf(needle, start);
    if (offset === -1) return;
    yield offset;
    start = offset + needle.length;
  }
}

export function normalizeChatFindText(text: string): string {
  // Replace each character separately to preserve offsets into original DOM text.
  return text.replace(/[\n\r\t\f]/g, " ");
}

import { getSyntaxHighlighterPromise } from "./syntaxHighlighting";
import type { ComposerMarkdownStyleRun } from "./composerMarkdownPresentation";
import type { DiffThemeName } from "./diffRendering";

const maxHighlightedLength = 20_000;
const deferAboveLength = 2_000;
const longBlockDelayMs = 300;

async function highlight(code: string, language: string, theme: DiffThemeName) {
  const highlighter = await getSyntaxHighlighterPromise(language);
  const { tokens } = highlighter.codeToTokens(code, { lang: language, theme });
  const colors: ComposerMarkdownStyleRun[] = [];
  let offset = 0;
  for (const [index, line] of tokens.entries()) {
    if (index > 0) {
      offset += code.startsWith("\r\n", offset) ? 2 : 1;
    }
    for (const token of line) {
      const start = offset;
      offset += token.content.length;
      if (code.slice(start, offset) !== token.content) return [];
      if (token.color && /^#[\da-f]{3,8}$/i.test(token.color) && token.content.trim()) {
        colors.push({ start, end: offset, style: `color:${token.color};` });
      }
    }
  }
  return colors;
}

type Block = { start: number; end: number; language: string };
type CacheEntry = { pending: boolean; colors: readonly ComposerMarkdownStyleRun[] | null };

export function createComposerCodeHighlighting(theme: DiffThemeName, onColors: () => void) {
  const cache = new Map<string, CacheEntry>();
  let active: Array<{ start: number; code: string; language: string; key: string }> = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  const paint = ({ key, code, language }: (typeof active)[number]) => {
    const entry = cache.get(key);
    if (!entry || entry.pending || entry.colors) return;
    entry.pending = true;
    void highlight(code, language, theme)
      .catch(() => [])
      .then((colors) => {
        if (cache.get(key) !== entry) return;
        entry.colors = colors;
        entry.pending = false;
        if (colors.length > 0) onColors();
      });
  };

  return {
    update(source: string, blocks: readonly Block[]) {
      clearTimeout(timer);
      active = blocks
        .filter(({ start, end }) => end - start <= maxHighlightedLength)
        .map(({ start, end, language }) => {
          const code = source.slice(start, end);
          return { start, code, language, key: JSON.stringify([language, code]) };
        });
      const live = new Set(active.map(({ key }) => key));
      for (const key of cache.keys()) {
        if (!live.has(key)) cache.delete(key);
      }
      for (const block of active) {
        if (!cache.has(block.key)) cache.set(block.key, { pending: false, colors: null });
        if (block.code.length <= deferAboveLength) paint(block);
      }
      const long = active.filter(({ code }) => code.length > deferAboveLength);
      if (long.length > 0) timer = setTimeout(() => long.forEach(paint), longBlockDelayMs);
    },
    colors() {
      return active.flatMap(({ start, key }) =>
        (cache.get(key)?.colors ?? []).map(({ start: from, end, style }) => ({
          start: start + from,
          end: start + end,
          style,
        })),
      );
    },
    dispose() {
      clearTimeout(timer);
      active = [];
      cache.clear();
    },
  };
}

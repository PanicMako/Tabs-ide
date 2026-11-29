import { mathFromMarkdown } from "mdast-util-math";
import { math } from "micromark-extension-llm-math";
import rehypeKatex from "rehype-katex";
import type { Data, Plugin } from "unified";

// Use the same delimiter parser as T3's editor. It handles Markdown escapes and
// ignores prices and unpaired shell variables when reading single-dollar math.
export const remarkChatMath: Plugin<[{ source: string; skillNames: ReadonlySet<string> }?]> =
  function (options) {
    const data: Data & {
      micromarkExtensions?: Array<ReturnType<typeof math>>;
      fromMarkdownExtensions?: Array<ReturnType<typeof mathFromMarkdown>>;
    } = this.data();
    const extension = math();
    const dollarMath = extension.text?.[36];
    if (options?.skillNames.size && dollarMath && !Array.isArray(dollarMath)) {
      const { source, skillNames } = options;
      const skillToken = /\$([a-zA-Z0-9][a-zA-Z0-9:_-]*)(?=[\s*~\]]|$)/uy;
      const skillAt = (offset: number) => {
        skillToken.lastIndex = offset;
        const name = skillToken.exec(source)?.[1];
        return name !== undefined && skillNames.has(name);
      };
      extension.text![36] = {
        ...dollarMath,
        tokenize(effects, ok, nok) {
          const start = this.now().offset;
          return dollarMath.tokenize.call(
            this,
            effects,
            (code) => {
              const close = this.now().offset - 1;
              // A dollar after opening Markdown or whitespace can introduce a skill or
              // another formula. Do not pair it with a skill earlier in the paragraph.
              const single = source[start + 1] !== "$" && source[close - 1] !== "$";
              const startsNewToken =
                /[\s[*_~]/u.test(source[close - 1] ?? "") &&
                /[^\s\p{P}]/u.test(source[close + 1] ?? "");
              return single && startsNewToken && (skillAt(start) || skillAt(close))
                ? nok(code)
                : ok(code);
            },
            nok,
          );
        },
      };
    }
    (data.micromarkExtensions ??= []).push(extension);
    (data.fromMarkdownExtensions ??= []).push(mathFromMarkdown());
  };

export function mayContainChatMath(text: string): boolean {
  const firstDollar = text.indexOf("$");
  return (
    (firstDollar !== -1 && text.includes("$", firstDollar + 1)) ||
    text.includes("\\(") ||
    text.includes("\\[") ||
    (text.includes("math") && (text.includes("```") || text.includes("~~~")))
  );
}

const typeset: ReturnType<typeof rehypeKatex> = rehypeKatex({ strict: "ignore" });
type MathRoot = Parameters<typeof typeset>[0];
type MathNode = MathRoot | MathRoot["children"][number];

function hasClosingFence(text: string, start: number, end: number): boolean {
  const source = text.slice(start, end);
  const open = /^[ \t]*(`{3,}|~{3,})/.exec(source)?.[1];
  if (!open) return true;
  const lastBreak = Math.max(source.lastIndexOf("\n"), source.lastIndexOf("\r"));
  if (lastBreak === -1) return false;
  const lastLine = source.slice(lastBreak + 1);
  const close = /^[ \t>]*(`{3,}|~{3,})[ \t]*$/.exec(lastLine)?.[1];
  if (!close || close[0] !== open[0] || close.length < open.length) return false;
  // A quote prefix can appear on a closing line only within a quoted opening.
  if (!lastLine.includes(">")) return true;
  const firstBreak = Math.max(text.lastIndexOf("\n", start - 1), text.lastIndexOf("\r", start - 1));
  return text.slice(firstBreak + 1, start).includes(">");
}

/** Keep an unfinished explicit math fence as source until its closing delimiter arrives. */
export function rehypeChatMath(): ReturnType<typeof rehypeKatex> {
  return (tree: MathRoot, file: Parameters<typeof typeset>[1]) => {
    const source = String(file);
    const restore: Array<() => void> = [];
    const visit = (node: MathNode) => {
      if (node.type === "element" && node.tagName === "code") {
        const classes = node.properties.className;
        const start = node.position?.start.offset;
        const end = node.position?.end.offset;
        if (
          Array.isArray(classes) &&
          classes.includes("language-math") &&
          !classes.includes("math-inline") &&
          !classes.includes("math-display") &&
          start !== undefined &&
          end !== undefined &&
          !hasClosingFence(source, start, end)
        ) {
          node.properties.className = classes.filter((name) => name !== "language-math");
          restore.push(() => {
            node.properties.className = classes;
          });
        }
      }
      if ("children" in node) node.children.forEach(visit);
    };
    visit(tree);
    try {
      typeset(tree, file);
    } finally {
      restore.forEach((reset) => reset());
    }
  };
}

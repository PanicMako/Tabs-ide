type TextEdit = { start: number; end: number; text: string };
type BlockEdit = { edits: TextEdit[]; selectionStart: number; selectionEnd: number };

const indent = "  ";
const fencePattern = /^([ \t]*)(`{3,}|~{3,})([^\n]*)$/;
const listPattern = /^([ \t]*)([-+*]|(\d+)[.)])([ \t]+)(?:\[([ xX])\][ \t]+)?/;
const quotePattern = /^([ \t]*(?:>[ \t]*)*>[ \t]?)(.*)$/;

function lineEnd(text: string, offset: number): number {
  const next = text.indexOf("\n", offset);
  return next === -1 ? text.length : next;
}

function lineStart(text: string, offset: number): number {
  return offset === 0 ? 0 : text.lastIndexOf("\n", offset - 1) + 1;
}

function matchingCloser(line: string, opening: string): boolean {
  const match = fencePattern.exec(line);
  return Boolean(
    match?.[2] &&
    match[2][0] === opening[0] &&
    match[2].length >= opening.length &&
    match[3]?.trim() === "",
  );
}

function openingFence(line: string): RegExpExecArray | null {
  const match = fencePattern.exec(line);
  return match?.[2]?.startsWith("`") && match[3]?.includes("`") ? null : match;
}

function openFenceBefore(text: string, offset: number): string | null {
  let open: string | null = null;
  for (let start = 0; start < offset; ) {
    const end = lineEnd(text, start);
    const line = text.slice(start, end);
    if (open) {
      if (matchingCloser(line, open)) open = null;
    } else {
      open = openingFence(line)?.[2] ?? null;
    }
    start = end + 1;
  }
  return open;
}

function replace(start: number, end: number, text: string, caret = start + text.length): BlockEdit {
  return { edits: [{ start, end, text }], selectionStart: caret, selectionEnd: caret };
}

function indentationEdit(
  text: string,
  start: number,
  end: number,
  outdent: boolean,
  quoted: boolean,
): BlockEdit {
  const edits: TextEdit[] = [];
  let selectionStart = start;
  let selectionEnd = end;
  const lastLine = lineStart(text, Math.max(start, end - 1));
  for (let offset = lineStart(text, start); offset <= lastLine; ) {
    const endOfLine = lineEnd(text, offset);
    const prefix = quoted ? (quotePattern.exec(text.slice(offset, endOfLine))?.[1] ?? "") : "";
    const editStart = offset + prefix.length;
    const remove = outdent
      ? (/^(?:\t| {1,2})/.exec(text.slice(editStart, editStart + 2))?.[0].length ?? 0)
      : 0;
    const inserted = outdent ? "" : indent;
    if (remove > 0 || inserted.length > 0) {
      edits.push({ start: editStart, end: editStart + remove, text: inserted });
      if (editStart <= start)
        selectionStart += inserted.length - Math.min(remove, start - editStart);
      if (editStart <= end) selectionEnd += inserted.length - Math.min(remove, end - editStart);
    }
    offset = endOfLine + 1;
  }
  return { edits: edits.reverse(), selectionStart, selectionEnd };
}

export function composerMarkdownBlockEdit(
  text: string,
  start: number,
  end: number,
  key: "Enter" | "Tab" | "Backspace",
  shift: boolean,
): BlockEdit | null {
  const startOfLine = lineStart(text, start);
  const endOfLine = lineEnd(text, startOfLine);
  const line = text.slice(startOfLine, endOfLine);
  const fence = openFenceBefore(text, startOfLine);
  const quote = quotePattern.exec(line);
  const quotePrefix = quote?.[1] ?? "";
  const list = listPattern.exec(quote?.[2] ?? line);
  if (key === "Backspace") {
    if (!fence || shift || start !== end || start !== startOfLine || startOfLine === 0) {
      return null;
    }
    const openerStart = lineStart(text, startOfLine - 1);
    const opener = openingFence(text.slice(openerStart, startOfLine - 1));
    if (opener?.[2] !== fence) return null;
    const edits: TextEdit[] = [];
    for (let offset = startOfLine; offset < text.length; ) {
      const next = lineEnd(text, offset);
      if (matchingCloser(text.slice(offset, next), fence)) {
        const start = offset > startOfLine && next === text.length ? offset - 1 : offset;
        edits.push({ start, end: Math.min(text.length, next + 1), text: "" });
        break;
      }
      offset = next + 1;
    }
    edits.push({ start: openerStart, end: startOfLine, text: "" });
    return { edits, selectionStart: openerStart, selectionEnd: openerStart };
  }
  if (fence && end > endOfLine) {
    const finalLine = lineEnd(text, lineStart(text, end));
    const lines = text.slice(startOfLine, finalLine).split("\n");
    if (lines.some((entry) => matchingCloser(entry, fence))) return null;
  }

  if (key === "Tab") {
    if (!fence && !list) return null;
    if (fence && matchingCloser(line, fence)) return null;
    return indentationEdit(text, start, end, shift, !fence && quote !== null);
  }

  if (fence) {
    if (start === end && end === endOfLine) {
      const followingStart = endOfLine + 1;
      const followingEnd = lineEnd(text, followingStart);
      const following = text.slice(followingStart, followingEnd);
      if (matchingCloser(line, fence)) {
        if (matchingCloser(following, fence)) {
          return followingEnd < text.length
            ? replace(startOfLine, followingEnd, line, startOfLine + line.length + 1)
            : replace(startOfLine, followingEnd, `${line}\n`);
        }
        return end < text.length ? replace(end, end, "", end + 1) : replace(end, end, "\n");
      }
      const previous = text.slice(lineStart(text, Math.max(0, startOfLine - 1)), startOfLine - 1);
      if (line.trim() === "" && previous.trim() === "") {
        if (matchingCloser(following, fence)) {
          return followingEnd < text.length
            ? replace(followingEnd, followingEnd, "", followingEnd + 1)
            : replace(followingEnd, followingEnd, "\n");
        }
        if (end === text.length) return replace(startOfLine, end, `${fence}\n`);
      }
    }
    const leading = /^[ \t]*/.exec(text.slice(startOfLine, start))?.[0] ?? "";
    return replace(start, end, `\n${leading}`);
  }

  const opening = openingFence(line);
  if (opening?.[2] && start === endOfLine && end === start) {
    const followingStart = endOfLine + 1;
    const following = text.slice(followingStart, lineEnd(text, followingStart));
    const leading = opening[1] ?? "";
    const newline = `\n${leading}`;
    return matchingCloser(following, opening[2])
      ? replace(start, end, newline)
      : replace(start, end, `${newline}\n${leading}${opening[2]}`, start + newline.length);
  }

  if (!shift) return null;
  if (list) {
    const leading = list[1] ?? "";
    const content = line.slice(quotePrefix.length + list[0].length);
    if (content.trim() === "" && start === end && end === endOfLine) {
      const outdented = leading.replace(/(?:\t| {1,2})$/, "");
      return replace(
        startOfLine,
        endOfLine,
        quotePrefix + (leading ? outdented + list[0].slice(leading.length) : ""),
      );
    }
    const number = list[3];
    const marker =
      number && Number.isSafeInteger(Number(number) + 1)
        ? `${Number(number) + 1}${list[2]?.slice(-1)}`
        : list[2];
    const checkbox = list[5] === undefined ? "" : "[ ] ";
    return replace(start, end, `\n${quotePrefix}${leading}${marker} ${checkbox}`);
  }
  if (quote) {
    if ((quote[2] ?? "").trim() === "" && start === end && end === endOfLine) {
      return replace(startOfLine, endOfLine, quotePrefix.replace(/>[ \t]*$/, ""));
    }
    return replace(start, end, `\n${quotePrefix}`);
  }
  return null;
}

import { describe, expect, it } from "vitest";
import type { IBuffer, IBufferCell, IBufferLine } from "@xterm/xterm";

import {
  collectTerminalBufferLinks,
  extractTerminalLinks,
  isTerminalLinkActivation,
  resolvePathLinkTarget,
  resolveTerminalPathLinkTarget,
} from "./terminal-links";

describe("extractTerminalLinks", () => {
  it("finds http urls and path tokens", () => {
    const line =
      "failed at https://example.com/docs and src/components/ThreadTerminalDrawer.tsx:42";
    expect(extractTerminalLinks(line)).toEqual([
      {
        kind: "url",
        text: "https://example.com/docs",
        start: 10,
        end: 34,
      },
      {
        kind: "path",
        text: "src/components/ThreadTerminalDrawer.tsx:42",
        start: 39,
        end: 81,
      },
    ]);
  });

  it("trims trailing punctuation from links", () => {
    const line = "(https://example.com/docs), ./src/main.ts:12.";
    expect(extractTerminalLinks(line)).toEqual([
      {
        kind: "url",
        text: "https://example.com/docs",
        start: 1,
        end: 25,
      },
      {
        kind: "path",
        text: "./src/main.ts:12",
        start: 28,
        end: 44,
      },
    ]);
  });

  it.each([
    ["src/main.ts(42,7): error TS2322", "src/main.ts:42:7"],
    ['  File "main.py", line 12, in f', "main.py:12"],
    ["./run.sh: line 3: failed", "./run.sh:3"],
    ["app/(home)/[[...slug]]/page.tsx:3:5", "app/(home)/[[...slug]]/page.tsx:3:5"],
    ["گزارش‌ها/界.md", "گزارش‌ها/界.md"],
    ["C:\\repo\\a.ts:3", "C:\\repo\\a.ts:3"],
    ["  at file:///repo/a%20b.mjs:2:9", "file:///repo/a%20b.mjs:2:9"],
  ])("recognizes file locations in %s", (line, target) => {
    expect(extractTerminalLinks(line)).toMatchObject([{ kind: "path", text: target }]);
  });
});

const createLine = (
  text: string,
  isWrapped = false,
  widths?: ReadonlyArray<number>,
): IBufferLine => ({
  isWrapped,
  length: widths?.length ?? text.length,
  translateToString: (trim) => (trim ? text.trimEnd() : text),
  getCell: (column) =>
    ({
      getChars: () =>
        text[column - (widths?.slice(0, column).filter((width) => width === 0).length ?? 0)] ?? "",
      getWidth: () => widths?.[column] ?? 1,
    }) as IBufferCell,
});

const bufferWith = (...lines: IBufferLine[]): Pick<IBuffer, "getLine" | "getNullCell"> => ({
  getLine: (index) => lines[index],
  getNullCell: () => ({}) as IBufferCell,
});

describe("collectTerminalBufferLinks", () => {
  it("returns a wrapped URL with the same range from either physical row", () => {
    const buffer = bufferWith(createLine("see https://example."), createLine("com/a ", true));
    const links = collectTerminalBufferLinks(buffer, 1, 20);
    expect(links).toMatchObject([
      {
        kind: "url",
        text: "https://example.com/a",
        range: { start: { x: 5, y: 1 }, end: { x: 5, y: 2 } },
      },
    ]);
    expect(collectTerminalBufferLinks(buffer, 2, 20)).toEqual(links);
  });

  it("maps a link after a double-width glyph to terminal cells", () => {
    const text = "界 ./a";
    const buffer = bufferWith(createLine(text, false, [2, 0, 1, 1, 1, 1]));
    expect(collectTerminalBufferLinks(buffer, 1, 6)).toMatchObject([
      {
        text: "./a",
        range: { start: { x: 4, y: 1 }, end: { x: 6, y: 1 } },
      },
    ]);
  });

  it("does not return a partial target from excessive wrapping", () => {
    const buffer = bufferWith(
      createLine("https://"),
      ...Array.from({ length: 16 }, () => createLine("abcdefgh", true)),
    );
    expect(collectTerminalBufferLinks(buffer, 1, 8)).toEqual([]);
    expect(collectTerminalBufferLinks(buffer, 17, 8)).toEqual([]);
  });
});

describe("resolveTerminalPathLinkTarget", () => {
  it("decodes local file URIs and their line and column", () => {
    expect(resolveTerminalPathLinkTarget("file:///repo/a%20b.mjs:2:9", "/workspace")).toBe(
      "/repo/a b.mjs:2:9",
    );
    expect(resolveTerminalPathLinkTarget("file://localhost/repo/a.ts#L3C4", "/workspace")).toBe(
      "/repo/a.ts:3:4",
    );
    expect(resolveTerminalPathLinkTarget("file://another-host/repo/a.ts", "/workspace")).toBeNull();
    expect(resolveTerminalPathLinkTarget("main.py:12", "/workspace")).toBe("/workspace/main.py:12");
  });
});

describe("resolvePathLinkTarget", () => {
  it("resolves relative paths against cwd", () => {
    expect(
      resolvePathLinkTarget(
        "src/components/ThreadTerminalDrawer.tsx:42:7",
        "/Users/julius/project",
      ),
    ).toBe("/Users/julius/project/src/components/ThreadTerminalDrawer.tsx:42:7");
  });

  it("keeps absolute paths unchanged", () => {
    expect(
      resolvePathLinkTarget("/Users/julius/project/src/main.ts:12", "/Users/julius/project"),
    ).toBe("/Users/julius/project/src/main.ts:12");
  });
});

describe("isTerminalLinkActivation", () => {
  it("requires cmd on macOS", () => {
    expect(
      isTerminalLinkActivation(
        {
          metaKey: true,
          ctrlKey: false,
        },
        "MacIntel",
      ),
    ).toBe(true);
    expect(
      isTerminalLinkActivation(
        {
          metaKey: false,
          ctrlKey: true,
        },
        "MacIntel",
      ),
    ).toBe(false);
  });

  it("requires ctrl on non-macOS", () => {
    expect(
      isTerminalLinkActivation(
        {
          metaKey: false,
          ctrlKey: true,
        },
        "Win32",
      ),
    ).toBe(true);
    expect(
      isTerminalLinkActivation(
        {
          metaKey: true,
          ctrlKey: false,
        },
        "Linux",
      ),
    ).toBe(false);
  });
});

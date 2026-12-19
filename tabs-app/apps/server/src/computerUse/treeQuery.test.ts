import { describe, expect, it } from "vitest";
import { matchingControlIndexes, readControl } from "./controlMatch.ts";
import { MAX_TREE_BYTES, treeBytes, treePage } from "./treePage.ts";
import { checkWaitCondition, evaluateWaitCondition } from "./treeQuery.ts";
import { parseComputerTreeText } from "./treeText.ts";

const makeTree = (body: string[]) =>
  [
    "App: Reports",
    'Window: "Quarterly \\"report\\"" at (150, -20) size 800x600 points.',
    "",
    ...body,
    "",
    String(body.length) + " elements.",
  ].join("\n");

const fixture = makeTree([
  '1 Window "Reports"',
  '\t2 Group "Personal"',
  '\t\t3 Button "Export" (disabled)',
  '\t\t4 StaticText "Export"',
  '\t5 Group "Team"',
  '\t\t6 Button "Export" (focused)',
  '\t\t7 CheckBox "Include \\"plates\\"" (checked)',
  '\t\t8 TextField "Title" value="Draft (disabled)"',
  '\t\t9 StaticText "Complete (checked)"',
  '\t\t10 Button "Save (disabled)"',
]);

describe("native control matching", () => {
  it("finds native button roles across platforms and excludes status and window labels from enabled checks", () => {
    const tree = makeTree([
      '1 frame "Export"',
      '\t2 pushbutton "Export" (disabled)',
      '\t3 static "Export"',
      '\t4 statusbar "Export"',
      '\t5 checkbutton "Export options" (unchecked)',
      '\t6 pushbutton "Send"',
      '\t7 Button/DefaultButton "Send"',
      '\t8 CheckBox "Include totals" (checked)',
      '\t9 RadioButton "Send"',
    ]);
    for (const role of ["button", "AXButton", "Push button", "pushbutton"]) {
      expect(treePage(tree, { control: { label: "Send", role } }).matchingIndexes).toEqual([6, 7]);
    }
    expect(
      treePage(tree, { control: { role: "AXButton/AXDefaultButton" } }).matchingIndexes,
    ).toEqual([7]);
    expect(
      treePage(tree, { control: { role: "check box", state: "checked" } }).matchingIndexes,
    ).toEqual([8]);
    expect(evaluateWaitCondition(tree, { enabled: "Export" })).toBeNull();
    expect(evaluateWaitCondition(tree, { enabled: "options" })?.indexes).toEqual(new Set([5]));
    expect(
      evaluateWaitCondition(tree, { control: { label: "Export", state: "enabled" } }),
    ).toBeNull();
    expect(evaluateWaitCondition(tree, { control: { role: "AX / AX" } })).toBeNull();
  });

  it("identifies editable AT-SPI text without treating static text or editor labels as commands", () => {
    const tree = makeTree([
      '1 Text "Save" value="(editable)"',
      '2 text "Save" value="Report" (editable) (focused)',
      '3 text "Save" (editable) (disabled)',
      '4 text "Save" (editable) (secure)',
    ]);
    const control = { role: "text", label: "Save", state: "enabled" } as const;
    expect(treePage(tree, { control }).matchingIndexes).toEqual([2]);
    expect(evaluateWaitCondition(tree, { control })?.indexes).toEqual(new Set([2]));
    expect(checkWaitCondition(tree, { enabled: "Save" })).toBeNull();
  });

  it("keeps clipped control matches uncertain in both waits and filtered snapshots", () => {
    const prefix = "r".repeat(100);
    const tree = makeTree(['1 Button "' + prefix + '..."', '2 Button "Save"']);
    const control = { role: "button", label: prefix + "eady" };
    const partial = treePage(tree, { control });
    expect(partial.matchingIndexes).toEqual([]);
    expect(partial.text).toContain("clipped");
    expect(partial.text).toContain("query");
    expect(partial.text).not.toContain("No matching elements");
    expect(treePage(tree, { control: { role: "button", label: "Open" } }).text).not.toContain(
      "clipped",
    );
    expect(checkWaitCondition(tree, { control })).toBe("incomplete");
  });

  it("never uses Save As or Save All as evidence that Save became enabled", () => {
    const menu = [
      '1 menuitem "Save As...      "',
      '2 menuitem "Save All      "',
      '3 menuitem "Save      " (disabled)',
      '4 button "Save As..."',
      '5 label "Save"',
    ];
    const disabled = makeTree([...menu, '6 button "SAVE" (disabled)']);
    expect(checkWaitCondition(disabled, { enabled: "save" })).toBeNull();
    expect(evaluateWaitCondition(disabled, { enabled: "Save As..." })?.indexes).toEqual(
      new Set([1, 4]),
    );
    const ready = makeTree([...menu, '6 button "Save"']);
    expect(evaluateWaitCondition(ready, { enabled: " SAVE " })?.indexes).toEqual(new Set([6]));
    expect(evaluateWaitCondition(ready, { text: "Save All", enabled: "Save" })?.indexes).toEqual(
      new Set([2, 6]),
    );
    const partial = makeTree(['1 button "Save As..."']);
    expect(checkWaitCondition(partial, { enabled: "Save" }, { truncated: true })).toBe(
      "incomplete",
    );
    expect(evaluateWaitCondition(ready, { enabled: "save" }, { truncated: true })?.indexes).toEqual(
      new Set([6]),
    );
  });

  it("resolves identical labels with exact role, parent and state and no sibling drift", () => {
    const match = { label: "EXPORT", role: "AXButton", within: "team", state: "enabled" } as const;
    const page = treePage(fixture, { control: match });
    expect(page.matchingIndexes).toEqual([6]);
    expect(page.shown).toEqual([1, 5, 6]);
    expect(page.text).not.toContain("Personal");
    expect(
      evaluateWaitCondition(fixture, { control: { ...match, within: "Personal" } }),
    ).toBeNull();
    expect(evaluateWaitCondition(fixture, { enabled: "Export" })?.indexes).toEqual(new Set([6]));
    expect(
      evaluateWaitCondition(fixture, {
        control: { role: "CheckBox", label: 'include "plates"', state: "checked" },
      })?.indexes,
    ).toEqual(new Set([7]));
  });

  it("treats quoted app text as data and keeps titles separate from window geometry", () => {
    expect(evaluateWaitCondition(fixture, { windowTitle: 'Quarterly "report"' })).not.toBeNull();
    for (const windowTitle of ["800x600", "Window:", "-20", "points"]) {
      expect(evaluateWaitCondition(fixture, { windowTitle })).toBeNull();
    }
    for (const text of ["StaticText", "focused", "10 Button", "elements.", "value="]) {
      expect(evaluateWaitCondition(fixture, { text })).toBeNull();
    }
    expect(
      evaluateWaitCondition(fixture, { text: "draft", enabled: "Save (disabled)" })?.indexes,
    ).toEqual(new Set([8, 10]));
    expect(
      evaluateWaitCondition(fixture, { control: { role: "StaticText", state: "checked" } }),
    ).toBeNull();
    expect(
      evaluateWaitCondition(fixture, { control: { role: "TextField", state: "disabled" } }),
    ).toBeNull();
    expect(evaluateWaitCondition(fixture, { text: "  ", enabled: "Export" })).toBeNull();
    expect(evaluateWaitCondition(fixture, { control: { state: "focused" } })).toBeNull();
    expect(
      evaluateWaitCondition(
        fixture,
        { windowTitle: "new", text: "draft" },
        { title: "New report" },
      ),
    ).not.toBeNull();
  });

  it("does not count repeated static labels, escaped state text or secure values as enabled actions", () => {
    const tree = makeTree([
      '1 Button "Send" (disabled)',
      '2 StaticText "Send"',
      '3 TextField "Password" (secure) value="secret"',
    ]);
    const nodes = parseComputerTreeText(tree).elements;
    expect(evaluateWaitCondition(tree, { enabled: "Send" })).toBeNull();
    expect(evaluateWaitCondition(tree, { text: "secret" })).toBeNull();
    expect(readControl(nodes[2]!).value).toBe("");
    expect(matchingControlIndexes(nodes, { role: "Button", state: "disabled" })).toEqual(
      new Set([1]),
    );
  });

  it("requires an observed, complete tree to conclude text has disappeared", () => {
    expect(evaluateWaitCondition(fixture, { absent: "Saving…" })).not.toBeNull();
    expect(evaluateWaitCondition(fixture, { absent: "Draft" })).toBeNull();
    expect(evaluateWaitCondition(fixture, { absent: "Saving…" }, { truncated: true })).toBeNull();
    expect(evaluateWaitCondition(makeTree([]), { absent: "Saving…" })).toBeNull();
    expect(
      evaluateWaitCondition(
        makeTree(['1 StaticText "' + " ".repeat(8) + "a".repeat(92) + '..."']),
        {
          absent: "Saving…",
        },
      ),
    ).toBeNull();
    expect(
      evaluateWaitCondition(makeTree(['1 StaticText "' + "a".repeat(160) + '..."']), {
        absent: "Saving…",
      }),
    ).toBeNull();
  });

  it("distinguishes a clipped field value from a full control label", () => {
    const prefix = "a".repeat(100);
    const tree = makeTree(['1 TextField "Title" value="' + prefix + '..."']);
    expect(checkWaitCondition(tree, { text: "done" })).toBe("incomplete");
    expect(checkWaitCondition(tree, { text: "..." })).toBe("incomplete");
    expect(checkWaitCondition(tree, { absent: "..." })).toBe("incomplete");
    expect(evaluateWaitCondition(tree, { text: "aaa" })?.indexes).toEqual(new Set([1]));
    expect(checkWaitCondition(tree, { enabled: "done" })).toBeNull();
    expect(checkWaitCondition(tree, { control: { label: "done" } })).toBeNull();
    expect(evaluateWaitCondition(tree, { control: { label: "Title" } })?.indexes).toEqual(
      new Set([1]),
    );
  });

  it("binds a reported value to the same named control and ancestor", () => {
    const tree = makeTree([
      '1 Group "Drafts"',
      '\t2 TextField "Status" value="Ready"',
      '3 Group "Published"',
      '\t4 TextField "Status" value="Preparing"',
      '\t5 TextField "Title" value="Ready"',
      '\t6 TextField "Passcode" (secure) value="Ready"',
      '\t7 TextField "Description" value="' + "a".repeat(100) + '..."',
    ]);
    const control = { role: "TextField", label: "Status", within: "Published", value: "ready" };
    expect(checkWaitCondition(tree, { control })).toBeNull();
    expect(treePage(tree, { control: { ...control, value: "PREPARING" } }).matchingIndexes).toEqual(
      [4],
    );
    expect(treePage(tree, { control: { ...control, label: "Passcode" } }).matchingIndexes).toEqual(
      [],
    );
    expect(
      treePage(tree, { control: { ...control, label: "Title", value: " " } }).matchingIndexes,
    ).toEqual([]);
    expect(
      checkWaitCondition(tree, {
        control: { ...control, label: "Description", value: "a".repeat(120) },
      }),
    ).toBe("incomplete");
    expect(treePage(tree, { control: { role: "AX" } }).matchingIndexes).toEqual([]);
  });

  it("never treats a synthetic ellipsis as a literal label, ancestor or state", () => {
    const prefix = "q".repeat(100);
    const clipped = prefix + "...";
    const tree = makeTree(['1 Group "' + clipped + '"', '\t2 Button "' + clipped + '"']);
    for (const condition of [
      { text: "..." },
      { enabled: "..." },
      { control: { role: "Button", label: clipped } },
      { control: { role: "Button", within: clipped } },
      { control: { role: "Button", label: prefix + " rest" } },
    ]) {
      expect(checkWaitCondition(tree, condition)).toBe("incomplete");
      expect(evaluateWaitCondition(tree, condition)).toBeNull();
    }
    expect(treePage(tree, { control: { label: clipped } }).matchingIndexes).toEqual([]);
    expect(checkWaitCondition(tree, { control: { role: "CheckBox", label: clipped } })).toBeNull();
    expect(checkWaitCondition(tree, { control: { role: "Button", label: "Done" } })).toBeNull();
    expect(
      checkWaitCondition(tree, { control: { role: "Button", state: "checked", label: clipped } }),
    ).toBeNull();
    expect(evaluateWaitCondition(tree, { enabled: "qqq" })?.indexes).toEqual(new Set([2]));
    expect(
      evaluateWaitCondition(makeTree(['1 Button "Open..."']), { control: { label: "Open..." } })
        ?.indexes,
    ).toEqual(new Set([1]));
  });
});

describe("bounded observation pages", () => {
  it("never mistakes a match count for a control or a filtered view for evidence of absence", () => {
    const results = treePage(fixture, { query: "Export", maxMatches: 1 });
    expect(parseComputerTreeText(results.text).elements.map(({ index }) => index)).toEqual(
      results.shown,
    );
    const empty = treePage(fixture, { query: "Missing" });
    expect(parseComputerTreeText(empty.text).elements).toEqual([]);
    for (const page of [results, empty, treePage(fixture, { startElementIndex: 8 })]) {
      expect(checkWaitCondition(page.text, { absent: "Personal report" })).toBe("incomplete");
    }
    expect(checkWaitCondition(fixture, { absent: "Personal report" })).toMatchObject({
      matches: [],
    });
  });

  it("returns every Unicode control in order with stable indexes and context, within a JSON budget", () => {
    const label = "🍎試".repeat(40);
    const tree = makeTree([
      '1 Window "Reports"',
      '\t2 Group "Team"',
      ...Array.from({ length: 1498 }, (_, i) => "\t\t" + (i + 3) + ' Button "' + label + i + '"'),
    ]);
    let start = 1;
    const shown = new Set<number>();
    let pages = 0;
    while (start <= 1500) {
      const page = treePage(tree, { startElementIndex: start });
      expect(treeBytes(page.text)).toBeLessThanOrEqual(MAX_TREE_BYTES);
      expect(checkWaitCondition(page.text, { absent: "Saving" })).toBe("incomplete");
      expect(page.text).toContain('2 Group "Team"');
      expect(page.text).not.toContain("\uFFFD");
      for (const index of page.shown ?? []) shown.add(index);
      pages++;
      if (!page.nextElementIndex) break;
      expect(page.nextElementIndex).toBeGreaterThan(start);
      start = page.nextElementIndex;
    }
    expect([...shown]).toEqual(Array.from({ length: 1500 }, (_, index) => index + 1));
    expect(pages).toBeGreaterThan(10);
  });

  it("continues a broad query with the next real match and retains ancestors", () => {
    const tree = makeTree([
      '1 Window "Reports"',
      '\t2 Group "Team"',
      ...Array.from({ length: 125 }, (_, i) => "\t\t" + (i + 3) + ' Button "Item ' + i + '"'),
    ]);
    const first = treePage(tree, { query: "item" });
    const second = treePage(tree, { query: "item", startElementIndex: first.nextElementIndex });
    expect(first).toMatchObject({ nextElementIndex: 63, matchCount: 125 });
    expect(second).toMatchObject({ nextElementIndex: 123, matchCount: 125 });
    expect(second.shown?.slice(0, 3)).toEqual([1, 2, 63]);
    expect(second.matchingIndexes?.[0]).toBe(63);
    expect(second.text).not.toContain('3 Button "Item 0"');
  });
});

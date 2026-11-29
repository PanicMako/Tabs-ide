import { describe, expect, it } from "vitest";

import { parseExtensionNotebookRequest } from "./extensionNotebookRequest";

describe("parseExtensionNotebookRequest", () => {
  it("maps each kind to its broker route without a project", () => {
    expect(parseExtensionNotebookRequest({ kind: "list" }).path).toBe(
      "/internal/extension-notebook/list",
    );
    expect(parseExtensionNotebookRequest({ kind: "models" }).body).toEqual({});
    expect(parseExtensionNotebookRequest({ kind: "apply", ops: [] }).body).toEqual({ ops: [] });
    const delegate = parseExtensionNotebookRequest({
      kind: "delegate",
      input: { text: "Do it", projectId: "other" },
    });
    expect(delegate.body).toEqual({ text: "Do it" });
  });

  it("bounds the op count and the delegate text", () => {
    const ops = Array.from({ length: 101 }, () => ({ op: "delete", id: "a" }));
    expect(() => parseExtensionNotebookRequest({ kind: "apply", ops })).toThrow(/at most 100/);
    expect(
      parseExtensionNotebookRequest({
        kind: "apply",
        ops: ops.slice(0, 100),
      }).path,
    ).toContain("apply");
    expect(() =>
      parseExtensionNotebookRequest({ kind: "delegate", input: { text: "x".repeat(8_001) } }),
    ).toThrow(/8000/);
    expect(() =>
      parseExtensionNotebookRequest({ kind: "delegate", input: { text: "  " } }),
    ).toThrow();
    expect(() => parseExtensionNotebookRequest({ kind: "nope" })).toThrow();
    expect(() => parseExtensionNotebookRequest(null)).toThrow();
  });
});

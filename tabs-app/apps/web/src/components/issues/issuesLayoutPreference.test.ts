import { describe, expect, it } from "vitest";
import { parseIssuesLayout } from "./issuesLayoutPreference";

describe("parseIssuesLayout", () => {
  it("keeps the selectable layouts", () => {
    expect(parseIssuesLayout("folio")).toBe("folio");
    expect(parseIssuesLayout("triage")).toBe("triage");
  });
  it("reads classic and unknown values as folio", () => {
    expect(parseIssuesLayout("classic")).toBe("folio");
    expect(parseIssuesLayout(null)).toBe("folio");
    expect(parseIssuesLayout("grid")).toBe("folio");
  });
});

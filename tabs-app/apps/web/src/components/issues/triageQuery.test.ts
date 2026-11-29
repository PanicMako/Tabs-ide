import { describe, expect, it } from "vitest";
import {
  parseTriageQuery,
  serializeTriageQuery,
  triageFilterTokens,
  type TriageFilters,
} from "./triageQuery";

describe("parseTriageQuery", () => {
  it("returns the defaults for an empty bar", () => {
    expect(parseTriageQuery("")).toEqual({
      status: "open",
      labels: [],
      assignee: undefined,
      sort: "updated",
      query: "",
      ignored: [],
    });
  });

  it("reads status, labels, assignee and sort and leaves the rest as the query", () => {
    expect(parseTriageQuery("focus is:closed label:bug assignee:me sort:new order")).toMatchObject({
      status: "closed",
      labels: ["bug"],
      assignee: "me",
      sort: "created",
      query: "focus order",
    });
  });

  it("accepts every status and both sort names, case-insensitively", () => {
    expect(parseTriageQuery("IS:ALL").status).toBe("all");
    expect(parseTriageQuery("is:open").status).toBe("open");
    expect(parseTriageQuery("Sort:Updated").sort).toBe("updated");
    expect(parseTriageQuery("sort:NEW").sort).toBe("created");
  });

  it("collects repeated labels once and keeps their case", () => {
    expect(parseTriageQuery("label:Bug label:ui label:Bug").labels).toEqual(["Bug", "ui"]);
  });

  it("keeps quoted label values together", () => {
    const parsed = parseTriageQuery('label:"needs review" label:bug crash');
    expect(parsed.labels).toEqual(["needs review", "bug"]);
    expect(parsed.query).toBe("crash");
  });

  it("treats an unterminated quote as running to the end", () => {
    expect(parseTriageQuery('label:"needs rev').labels).toEqual(["needs rev"]);
  });

  it("lets the last single-valued filter win", () => {
    const parsed = parseTriageQuery("is:closed is:all assignee:a assignee:b sort:new sort:updated");
    expect(parsed).toMatchObject({ status: "all", assignee: "b", sort: "updated" });
  });

  it("skips incomplete or unknown filter values instead of searching for them", () => {
    const parsed = parseTriageQuery("is:clo label: sort:oldest assignee: login");
    expect(parsed.status).toBe("open");
    expect(parsed.labels).toEqual([]);
    expect(parsed.query).toBe("login");
    expect(parsed.ignored).toEqual(["is:clo", "label:", "sort:oldest", "assignee:"]);
  });

  it("does not treat words that only contain a filter name as filters", () => {
    expect(parseTriageQuery("this:is not:label").query).toBe("this:is not:label");
    expect(parseTriageQuery("thesis:closed").query).toBe("thesis:closed");
  });

  it("keeps a quoted phrase in the free text with its spaces", () => {
    expect(parseTriageQuery('"exact phrase" is:closed').query).toBe('"exact phrase"');
  });

  it("collapses extra whitespace between words and trims the ends", () => {
    expect(parseTriageQuery("  tab   order  label:bug  ").query).toBe("tab order");
  });

  it("allows a filter in the middle of the text", () => {
    expect(parseTriageQuery("focus label:ui ring").query).toBe("focus ring");
  });
});

describe("serializeTriageQuery", () => {
  const base: TriageFilters = {
    status: "open",
    labels: [],
    assignee: undefined,
    sort: "updated",
    query: "",
  };

  it("writes nothing for the defaults", () => {
    expect(serializeTriageQuery(base)).toBe("");
  });

  it("writes filters in a fixed order and quotes values with spaces", () => {
    expect(
      serializeTriageQuery({
        status: "closed",
        labels: ["bug", "needs review"],
        assignee: "avery lee",
        sort: "created",
        query: "focus ring",
      }),
    ).toBe('is:closed label:bug label:"needs review" assignee:"avery lee" sort:new focus ring');
  });

  it("round-trips through the parser", () => {
    const filters: TriageFilters = {
      status: "all",
      labels: ["bug", "needs review"],
      assignee: "me",
      sort: "created",
      query: "tab order",
    };
    expect(parseTriageQuery(serializeTriageQuery(filters))).toMatchObject(filters);
  });

  it("drops quote characters that cannot be written back", () => {
    expect(serializeTriageQuery({ ...base, labels: ['a"b'] })).toBe("label:ab");
    expect(serializeTriageQuery({ ...base, labels: ['"'] })).toBe("");
  });
});

describe("triageFilterTokens", () => {
  it("lists only non-default filters, each with the filters left after removing it", () => {
    const filters: TriageFilters = {
      status: "closed",
      labels: ["bug", "ui"],
      assignee: "me",
      sort: "created",
      query: "focus",
    };
    const tokens = triageFilterTokens(filters);
    expect(tokens.map((token) => token.text)).toEqual([
      "is:closed",
      "label:bug",
      "label:ui",
      "assignee:me",
      "sort:new",
    ]);
    expect(tokens[1]!.without.labels).toEqual(["ui"]);
    expect(tokens[0]!.without.status).toBe("open");
    expect(tokens[3]!.without.assignee).toBeUndefined();
    expect(tokens[4]!.without.sort).toBe("updated");
  });

  it("is empty for the defaults", () => {
    expect(
      triageFilterTokens({
        status: "open",
        labels: [],
        assignee: undefined,
        sort: "updated",
        query: "free text",
      }),
    ).toEqual([]);
  });
});

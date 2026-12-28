import { describe, expect, it } from "vitest";

import {
  HOST_PULL_REQUEST_VIEW_NAME_MAX_LENGTH,
  hostPullRequestViewMatches,
  hostPullRequestViewNameError,
  hostPullRequestViewsStorageKey,
  normalizeHostPullRequestViewFilters,
  selectHostPullRequestView,
  sortHostPullRequestEntries,
  type HostPullRequestView,
  type HostPullRequestViewFilters,
} from "./hostPullRequestSavedViews";

const filters = (
  overrides: Partial<HostPullRequestViewFilters> = {},
): HostPullRequestViewFilters => ({
  state: "open",
  query: "",
  sort: "updated",
  ...overrides,
});

const view = (overrides: Partial<HostPullRequestView> = {}): HostPullRequestView => ({
  id: "view-1",
  name: "Open pull requests",
  filters: filters(),
  ...overrides,
});

describe("hostPullRequestViewsStorageKey", () => {
  it("is stable for one project, host, and environment", () => {
    const scope = { environmentId: "env-1", projectId: "proj-1", provider: "forgejo" };
    expect(hostPullRequestViewsStorageKey(scope)).toBe(
      hostPullRequestViewsStorageKey({ ...scope }),
    );
  });

  it("keeps projects, environments, and hosts on separate key spaces", () => {
    const base = { environmentId: "env-1", projectId: "proj-1", provider: "forgejo" };
    const key = hostPullRequestViewsStorageKey(base);
    expect(hostPullRequestViewsStorageKey({ ...base, projectId: "proj-2" })).not.toBe(key);
    expect(hostPullRequestViewsStorageKey({ ...base, environmentId: "env-2" })).not.toBe(key);
    expect(hostPullRequestViewsStorageKey({ ...base, provider: "gitcafe" })).not.toBe(key);
  });

  it("treats an absent project or environment as its own scope", () => {
    const key = hostPullRequestViewsStorageKey({ provider: "forgejo" });
    expect(key).not.toBe(
      hostPullRequestViewsStorageKey({ projectId: "proj-1", provider: "forgejo" }),
    );
    expect(key).not.toBe(
      hostPullRequestViewsStorageKey({ environmentId: "env-1", provider: "forgejo" }),
    );
  });
});

describe("normalizeHostPullRequestViewFilters", () => {
  it("keeps filters the panel offers", () => {
    expect(
      normalizeHostPullRequestViewFilters(
        filters({ state: "merged", query: "#12", sort: "oldest" }),
      ),
    ).toEqual({
      state: "merged",
      query: "#12",
      sort: "oldest",
    });
  });

  it("falls back to the default list for anything it does not recognise", () => {
    expect(normalizeHostPullRequestViewFilters({ state: "closed?", sort: "largest" })).toEqual(
      filters(),
    );
    expect(normalizeHostPullRequestViewFilters(undefined)).toEqual(filters());
    expect(normalizeHostPullRequestViewFilters(null)).toEqual(filters());
  });

  it("drops an absent or non-string query and bounds a long one", () => {
    expect(normalizeHostPullRequestViewFilters({ query: 7 }).query).toBe("");
    expect(normalizeHostPullRequestViewFilters({}).query).toBe("");
    const bounded = normalizeHostPullRequestViewFilters({ query: `  ${"a".repeat(250)}  ` }).query;
    expect(bounded).toHaveLength(200);
    expect(normalizeHostPullRequestViewFilters({ query: "  label:bug  " }).query).toBe("label:bug");
  });
});

describe("hostPullRequestViewMatches", () => {
  it("matches the same list controls regardless of how they were stored", () => {
    expect(hostPullRequestViewMatches(view(), filters())).toBe(true);
    expect(
      hostPullRequestViewMatches(
        view({ filters: filters({ query: " label:bug " }) }),
        filters({ query: "label:bug" }),
      ),
    ).toBe(true);
    expect(
      hostPullRequestViewMatches(
        // An older entry saved before sort existed still matches the default order.
        view({ filters: { state: "open", query: "" } as unknown as HostPullRequestViewFilters }),
        filters(),
      ),
    ).toBe(true);
  });

  it("reports a changed state, query, or sort as a different view", () => {
    expect(hostPullRequestViewMatches(view(), filters({ state: "merged" }))).toBe(false);
    expect(hostPullRequestViewMatches(view(), filters({ query: "author:me" }))).toBe(false);
    expect(hostPullRequestViewMatches(view(), filters({ sort: "oldest" }))).toBe(false);
  });
});

describe("selectHostPullRequestView", () => {
  const open = view({ id: "open", name: "Open" });
  const mine = view({ id: "mine", name: "Mine", filters: filters({ query: "author:me" }) });

  it("marks the chosen view modified once the list stops matching it", () => {
    expect(selectHostPullRequestView([open, mine], "open", () => false)).toEqual({
      view: open,
      modified: true,
    });
    expect(selectHostPullRequestView([open, mine], "open", () => true)).toEqual({
      view: open,
      modified: false,
    });
  });

  it("falls back to the first view that matches, and to nothing when none do", () => {
    expect(
      selectHostPullRequestView([open, mine], null, (candidate) => candidate.id === "mine"),
    ).toEqual({
      view: mine,
      modified: false,
    });
    expect(selectHostPullRequestView([open, mine], "gone", () => false).view).toBeUndefined();
  });
});

describe("hostPullRequestViewNameError", () => {
  const views = [view({ id: "a", name: "Open pull requests" })];

  it("requires a name within the length limit", () => {
    expect(hostPullRequestViewNameError("", views)).toBe("Enter a name for this view.");
    expect(hostPullRequestViewNameError("   ", views)).toBe("Enter a name for this view.");
    expect(
      hostPullRequestViewNameError("x".repeat(HOST_PULL_REQUEST_VIEW_NAME_MAX_LENGTH + 1), views),
    ).toContain(String(HOST_PULL_REQUEST_VIEW_NAME_MAX_LENGTH));
    expect(
      hostPullRequestViewNameError("x".repeat(HOST_PULL_REQUEST_VIEW_NAME_MAX_LENGTH), views),
    ).toBeNull();
  });

  it("rejects a duplicate name but not the view being renamed", () => {
    expect(hostPullRequestViewNameError("open PULL REQUESTS", views)).toBe(
      "A view with this name already exists.",
    );
    expect(hostPullRequestViewNameError("Open pull requests", views, "a")).toBeNull();
    expect(hostPullRequestViewNameError("My review queue", views)).toBeNull();
  });
});

describe("sortHostPullRequestEntries", () => {
  const entries = [
    { id: "old-update", createdAt: "2026-01-05T00:00:00Z", updatedAt: "2026-01-06T00:00:00Z" },
    { id: "new-update", createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-10T00:00:00Z" },
    { id: "newest", createdAt: "2026-02-01T00:00:00Z", updatedAt: "2026-01-07T00:00:00Z" },
  ];

  it("orders by update time by default, newest first", () => {
    expect(sortHostPullRequestEntries(entries, "updated").map((entry) => entry.id)).toEqual([
      "new-update",
      "newest",
      "old-update",
    ]);
  });

  it("orders by creation time when asked", () => {
    expect(sortHostPullRequestEntries(entries, "newest").map((entry) => entry.id)).toEqual([
      "newest",
      "old-update",
      "new-update",
    ]);
    expect(sortHostPullRequestEntries(entries, "oldest").map((entry) => entry.id)).toEqual([
      "new-update",
      "old-update",
      "newest",
    ]);
  });

  it("leaves the caller's array alone", () => {
    const input = [...entries];
    sortHostPullRequestEntries(input, "oldest");
    expect(input.map((entry) => entry.id)).toEqual(["old-update", "new-update", "newest"]);
  });
});

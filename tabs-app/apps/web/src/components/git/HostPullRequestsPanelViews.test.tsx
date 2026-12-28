import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import { HostPullRequestsPanel } from "./HostPullRequestsPanel";

function renderPanel() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <HostPullRequestsPanel api={null} projectId={null} provider="forgejo" branchName="main" />
    </QueryClientProvider>,
  );
}

describe("HostPullRequestsPanel saved views controls", () => {
  it("keeps the state filters and search the panel already had", () => {
    const html = renderPanel();
    expect(html).toContain('aria-label="Pull request state"');
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain("Open");
    expect(html).toContain("Merged");
    expect(html).toContain("Closed");
    expect(html).toContain('aria-label="Search pull requests"');
    expect(html).toContain("Search title, author:, label:, or #number");
    expect(html).toContain("Forgejo");
  });

  it("offers a sort choice and the saved views menu", () => {
    const html = renderPanel();
    expect(html).toContain('aria-label="Sort pull requests"');
    expect(html).toContain("Recently updated");
    expect(html).toContain("Saved views");
  });
});

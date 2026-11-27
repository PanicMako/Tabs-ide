import "../../index.css";
import { EnvironmentId, ProjectId } from "@tabs/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { LinkedPullRequestPanel } from "./LinkedPullRequestPanel";

const calls = vi.hoisted(() => ({
  detail: vi.fn(async () => {
    throw new Error("Host unavailable");
  }),
  activity: vi.fn(async () => ({ events: [] })),
  environmentApi: vi.fn(),
}));

vi.mock("../../connection/environmentApiRegistry", async (original) => ({
  ...(await original<typeof import("../../connection/environmentApiRegistry")>()),
  environmentApi: calls.environmentApi,
}));

it("requests the linked PR directly in the matching project's environment", async () => {
  calls.environmentApi.mockResolvedValue({
    pullRequests: { detail: calls.detail, activity: calls.activity },
  });
  const environmentId = EnvironmentId.makeUnsafe("remote-env");
  const reference = {
    host: "github.example.com",
    repository: "acme/tabs",
    projectId: ProjectId.makeUnsafe("other-project"),
    number: 721,
  };
  const url = "https://github.example.com/acme/tabs/pull/721/files";
  const onBack = vi.fn();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = await render(
    <QueryClientProvider client={client}>
      <LinkedPullRequestPanel
        target={{ environmentId, projectName: "Tabs", reference, url }}
        onBack={onBack}
      />
    </QueryClientProvider>,
  );
  try {
    await expect
      .element(page.getByRole("heading", { name: "Tabs · Pull request #721" }))
      .toHaveFocus();
    await expect.element(page.getByRole("alert")).toHaveTextContent("Host unavailable");
    expect(calls.environmentApi).toHaveBeenCalledWith(environmentId);
    expect(calls.detail).toHaveBeenCalledWith(reference);
    const fallback = page.getByRole("link", { name: "Open in default browser" });
    await expect.element(fallback).toHaveAttribute("href", url);
    await expect.element(fallback).toHaveAttribute("data-link-target", "system");
    await page.getByRole("button", { name: "Pull requests", exact: true }).click();
    expect(onBack).toHaveBeenCalledOnce();
  } finally {
    await view.unmount();
    client.clear();
  }
});

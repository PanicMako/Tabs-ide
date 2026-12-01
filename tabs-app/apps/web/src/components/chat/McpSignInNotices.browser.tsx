import "../../index.css";
import { ProviderThreadId, ThreadId, type OrchestrationThreadActivity } from "@tabs/contracts";
import { page, userEvent } from "vitest/browser";
import { expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { activityFromTurnItem } from "../../state/turnItemActivities";
import { openInSystemBrowser } from "../../browserLinkTarget";
import { McpSignInNotices } from "./McpSignInNotices";

vi.mock("../../browserLinkTarget", () => ({ openInSystemBrowser: vi.fn(async () => {}) }));

it("shows a provider notice, opens the authorization page, and submits the pasted address", async () => {
  const threadId = ThreadId.make("calendar-thread");
  const providerThreadId = ProviderThreadId.make("calendar-provider-thread");
  const activity = activityFromTurnItem({
    type: "system_notice",
    id: "mcp-notice",
    status: "completed",
    title: "Calendar authorization",
    mcpSignIn: { server: "calendar" },
    providerThreadId,
  }) as OrchestrationThreadActivity;
  const start = vi.fn(async () => ({
    authorizationUrl: "https://calendar.example.test/authorize",
    signedInAt: null,
  }));
  const complete = vi.fn(async () => ({ signedInAt: "2026-11-25T19:00:00Z" }));
  const view = await render(
    <McpSignInNotices
      activities={[activity]}
      api={{ start, complete }}
      threadId={threadId}
      activeProviderThreadId={providerThreadId}
    />,
  );
  try {
    await page.getByRole("button", { name: "Sign in to calendar" }).click();
    await expect.element(page.getByRole("dialog", { name: "Sign in to calendar" })).toBeVisible();
    expect(start).toHaveBeenCalledWith({ threadId, providerThreadId, server: "calendar" });
    await page.getByRole("button", { name: "Open authorization page" }).click();
    expect(openInSystemBrowser).toHaveBeenCalledWith("https://calendar.example.test/authorize");
    const callbackUrl = "http://127.0.0.1:50091/callback?code=fixture";
    await page.getByLabelText("Callback address").fill(callbackUrl);
    await page.getByRole("button", { name: "Check sign-in" }).click();
    await expect.element(page.getByRole("status")).toHaveTextContent("calendar connected");
    expect(complete).toHaveBeenCalledWith({
      threadId,
      providerThreadId,
      server: "calendar",
      callbackUrl,
    });
    await expect.element(page.getByLabelText("Callback address")).not.toBeInTheDocument();
  } finally {
    await view.unmount();
  }
});

it("groups pending connectors and switches to direct sign-in for the last one", async () => {
  const threadId = ThreadId.make("connector-thread");
  const providerThreadId = ProviderThreadId.make("connector-provider-thread");
  const connectors = ["cloudflare", "github", "linear"];
  const activities = connectors.map(
    (server) =>
      activityFromTurnItem({
        type: "system_notice",
        id: `${server}-notice`,
        status: "completed",
        title: `Sign in to ${server}`,
        mcpSignIn: { server },
        providerThreadId,
      }) as OrchestrationThreadActivity,
  );
  const start = vi.fn(async () => ({
    authorizationUrl: null,
    signedInAt: "2026-11-25T19:00:00Z",
  }));
  const complete = vi.fn(async () => ({ signedInAt: "2026-11-25T19:00:00Z" }));
  const view = await render(
    <McpSignInNotices
      activities={activities}
      api={{ start, complete }}
      threadId={threadId}
      activeProviderThreadId={providerThreadId}
    />,
  );
  try {
    const details = page.getByRole("button", { name: /details/i });
    const cloudflare = page.getByRole("button", { name: "Sign in to cloudflare" });
    const github = page.getByRole("button", { name: "Sign in to github" });
    const linear = page.getByRole("button", { name: "Sign in to linear" });
    await expect.element(page.getByText("3 connectors need sign-in")).toBeVisible();
    await expect.element(details).toHaveAttribute("aria-expanded", "false");
    await expect.element(cloudflare).not.toBeInTheDocument();

    details.element().focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(details).toHaveAttribute("aria-expanded", "true");
    await expect.element(cloudflare).toBeVisible();
    await expect.element(github).toBeVisible();
    await expect.element(linear).toBeVisible();

    await cloudflare.click();
    await expect.element(page.getByText("2 connectors need sign-in")).toBeVisible();
    await expect.element(cloudflare).not.toBeInTheDocument();
    await expect.element(details).toHaveFocus();
    await github.click();
    await expect.element(details).not.toBeInTheDocument();
    await expect.element(linear).toBeVisible();

    await linear.click();
    const notice = page.getByRole("region", { name: "MCP server sign-in" });
    await expect.element(notice.getByRole("status")).toHaveTextContent(/connected/i);
    await expect.element(linear).not.toBeInTheDocument();
    expect(start.mock.calls).toEqual(
      connectors.map((server) => [{ threadId, providerThreadId, server }]),
    );
    expect(complete).not.toHaveBeenCalled();
  } finally {
    await view.unmount();
  }
});

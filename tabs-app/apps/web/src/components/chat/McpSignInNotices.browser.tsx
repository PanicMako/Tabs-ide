import "../../index.css";
import { ProviderThreadId, ThreadId, type OrchestrationThreadActivity } from "@tabs/contracts";
import { page } from "vitest/browser";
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

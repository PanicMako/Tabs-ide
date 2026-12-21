import "../../index.css";
import { ProviderInstanceId, RunId } from "@tabs/contracts";
import type { ThreadUsageLimit } from "@tabs/client-runtime/state/usage-limit-recovery";
import { page } from "vitest/browser";
import { expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { makeTestServerProvider } from "../../test/serverProviderFixture";
import { UsageLimitRecoveryBanner } from "./UsageLimitRecoveryBanner";

const providers = ["Personal", "Office"].map((displayName) =>
  makeTestServerProvider({ driver: "codex", instanceId: displayName.toLowerCase(), displayName }),
);
const runId = RunId.make("stopped");
const resetAt = new Date(Date.now() + 3_600_000).toISOString();
const limit: ThreadUsageLimit = {
  runId,
  instanceId: ProviderInstanceId.make("personal"),
  error: "Usage limit exceeded",
  resetAt,
  stoppedAtMs: Date.now() - 60000,
  recovery: null,
  snoozedUntilMs: null,
  blocked: false,
};
const setup = () => ({
  providers,
  limit,
  selected: providers[0]!,
  timestampFormat: "12-hour" as const,
  busy: false,
  onSwitch: vi.fn(),
  onContinue: vi.fn(async () => {}),
  onChange: vi.fn(async () => {}),
});
const button = (name: string) => page.getByRole("button", { name, exact: true });
it.each(["tabs-dark", "tabs-monotone-light"])(
  "keeps the reset time legible over chat wallpaper in %s",
  async (theme) => {
    const { container } = await render(
      <div data-theme={theme} style={{ background: "linear-gradient(black, white)" }}>
        <UsageLimitRecoveryBanner {...setup()} />
      </div>,
    );
    const status = container.querySelector<HTMLElement>('[role="status"]')!;
    const time = status.querySelector("time")!;
    expect(time.dateTime).toBe(resetAt);
    const ctx = document.createElement("canvas").getContext("2d")!;
    // Use the browser to composite any translucent text against the actual theme color.
    const luminance = (color: string) => {
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 1, 1);
      const pixel = ctx.getImageData(0, 0, 1, 1).data;
      expect(pixel[3]).toBe(255);
      return [0.2126, 0.7152, 0.0722].reduce((sum, weight, index) => {
        const channel = pixel[index]! / 255;
        return (
          sum + weight * (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4)
        );
      }, 0);
    };
    const background = luminance(getComputedStyle(status).backgroundColor);
    const label = luminance(getComputedStyle(time).color);
    expect(
      (Math.max(label, background) + 0.05) / (Math.min(label, background) + 0.05),
    ).toBeGreaterThanOrEqual(4.5);
  },
);
it("targets only the stopped run and keeps switching separate from sending", async () => {
  const props = setup();
  const { rerender } = await render(<UsageLimitRecoveryBanner {...props} />);
  await expect.element(page.getByText("Personal usage limit reached")).toBeVisible();
  await button("Resume at reset").click();
  expect(props.onChange).toHaveBeenLastCalledWith({ runId, resetAt, autoResume: true });
  await button("Snooze until reset").click();
  expect(props.onChange).toHaveBeenLastCalledWith({ runId, resetAt, snooze: true });
  await button("Switch account").click();
  expect(props.onSwitch).toHaveBeenCalledOnce();
  expect(props.onContinue).not.toHaveBeenCalled();
  await rerender(<UsageLimitRecoveryBanner {...props} selected={providers[1]!} />);
  await button("Continue with Office").click();
  expect(props.onContinue).toHaveBeenCalledOnce();
});
it("cancels and wakes independently, and gives only the selected action a saving label", async () => {
  const props = setup();
  let finish!: () => void;
  props.onChange.mockReturnValueOnce(
    new Promise<void>((resolve) => {
      finish = resolve;
    }),
  );
  const armed = {
    ...limit,
    recovery: { runId, resetAt, snooze: true, autoResume: true },
    snoozedUntilMs: Date.parse(resetAt),
  };
  await render(<UsageLimitRecoveryBanner {...props} limit={armed} />);
  await button("Cancel auto-resume").click();
  await expect.element(button("Saving…")).toBeDisabled();
  await expect.element(button("Wake now")).toBeDisabled();
  expect(props.onChange).toHaveBeenCalledWith({ runId, resetAt, autoResume: false });
  finish();
  await button("Wake now").click();
  expect(props.onChange).toHaveBeenLastCalledWith({ runId, resetAt, snooze: false });
});
it("allows manual retry for unknown reset times, blocks pending requests and fits narrow panes", async () => {
  const props = setup();
  const { container, rerender } = await render(
    <div style={{ width: 260 }}>
      <UsageLimitRecoveryBanner {...props} limit={{ ...limit, resetAt: null }} />
    </div>,
  );
  await button("Retry now").click();
  expect(props.onContinue).toHaveBeenCalledOnce();
  expect(container.firstElementChild!.scrollWidth).toBeLessThanOrEqual(260);
  expect(button("Resume at reset").query()).toBeNull();
  await rerender(<UsageLimitRecoveryBanner {...props} limit={{ ...limit, blocked: true }} />);
  expect(container.querySelector("button")).toBeNull();
});
it("switches from scheduled actions to a manual retry at the reset deadline", async () => {
  const props = setup();
  await render(
    <UsageLimitRecoveryBanner
      {...props}
      limit={{ ...limit, resetAt: new Date(Date.now() + 600).toISOString() }}
    />,
  );
  await expect.element(button("Snooze until reset")).toBeVisible();
  await expect.element(button("Retry now")).toBeVisible();
  expect(button("Snooze until reset").query()).toBeNull();
});

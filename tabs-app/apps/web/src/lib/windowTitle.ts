import { useEffect } from "react";
import { APP_DISPLAY_NAME } from "~/branding";

export type WindowTitleStatus = "working" | "needs-input" | "needs-approval" | null;

export const threadActivityStatusLabels = {
  working: "Working",
  "needs-input": "Needs your input",
  "needs-approval": "Needs approval",
} satisfies Record<NonNullable<WindowTitleStatus>, string>;

const MAX_THREAD_TITLE = 60;

/**
 * "Needs your input · Fix the sidebar — Tabs". The status comes first so it survives a narrow
 * title bar or a window switcher that cuts the end off, and screen readers announce it on focus.
 */
export function windowTitleFor(input: {
  readonly threadTitle?: string | null | undefined;
  readonly projectTitle?: string | null | undefined;
  readonly status?: WindowTitleStatus | undefined;
  readonly appName?: string | undefined;
}): string {
  const app = input.appName ?? APP_DISPLAY_NAME;
  const raw = input.threadTitle?.trim() ?? "";
  if (raw.length === 0 && !input.status && !input.projectTitle?.trim()) return app;
  const title = raw.length > MAX_THREAD_TITLE ? `${raw.slice(0, MAX_THREAD_TITLE - 1)}…` : raw;
  const status = input.status ? threadActivityStatusLabels[input.status] : "";
  const lead = [status, title, input.projectTitle?.trim() ?? ""].filter(Boolean).join(" · ");
  return `${lead} — ${app}`;
}

/** Keeps the window title on the thread being looked at, and puts it back when it goes away. */
export function useWindowTitle(title: string | null, active = true): void {
  useEffect(() => {
    if (!active || title === null) return;
    const previous = document.title;
    document.title = title;
    return () => {
      document.title = previous;
    };
  }, [title, active]);
}

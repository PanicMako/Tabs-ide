import "./setup-typography.css";
import type { ReactNode } from "react";

const STEP_NAMES = ["Welcome", "App icon", "Appearance"] as const;

export function SetupCard({
  children,
  labelledBy,
  step,
}: {
  readonly children: ReactNode;
  readonly labelledBy: string;
  readonly step: 1 | 2 | 3;
}) {
  return (
    <section
      aria-labelledby={labelledBy}
      // setup-typography keeps setup on its bundled fonts whatever the app uses.
      className="setup-typography w-full max-w-[960px] rounded-shell border border-white/15 bg-black/[.62] p-6 shadow-2xl shadow-black/60 sm:p-10"
      style={{ fontFamily: "var(--font-sans)" }}
    >
      <div
        role="img"
        aria-label={`Setup step ${step} of 3`}
        className="mb-8 flex items-center gap-3 text-xs text-white/85"
        style={{ fontFamily: "var(--font-ui-meta)" }}
      >
        <span aria-hidden="true" className="tabular-nums text-[#dce4ff]">
          Step {step} of 3
        </span>
        <span aria-hidden="true" className="h-3 w-px bg-white/20" />
        <span aria-hidden="true">{STEP_NAMES[step - 1]}</span>
      </div>
      {children}
    </section>
  );
}

export const SETUP_ACTION_CLASS =
  "inline-flex items-center justify-center gap-3 rounded-full bg-white px-5 py-3 text-xs font-semibold text-neutral-800 transition-colors hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-white disabled:opacity-60";
export const SETUP_BACK_CLASS =
  "inline-flex items-center gap-2 rounded-full px-3 py-3 text-xs text-white/80 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white disabled:opacity-50";
export const SETUP_GHOST_CLASS =
  "inline-flex items-center gap-2 rounded-control px-3 py-2 text-xs font-medium text-white/80 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white disabled:opacity-50";
/** Quiet label above a step title. */
export const SETUP_EYEBROW_CLASS = "mb-4 text-xs text-white/85";

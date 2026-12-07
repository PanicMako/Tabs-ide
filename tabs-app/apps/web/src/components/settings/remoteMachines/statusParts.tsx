import { LoaderCircleIcon } from "lucide-react";
import gsap from "gsap";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { EnvironmentTriageButton } from "~/components/settings/EnvironmentTriageButton";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { cn } from "~/lib/utils";
import { useSurfaceMotionSettings } from "~/panelAnimations";

import { sectionFont, supportingFont } from "./fonts";
import { type BalanceMachine } from "./useLoadBalancing";
import type { Machine } from "./useMachines";

export function Folio({
  title,
  note,
  children,
}: {
  title: string;
  note?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-col gap-1 border-b border-border/60 pb-2">
        <h3 className="text-base font-semibold text-foreground" style={supportingFont}>
          {title}
        </h3>
        {note ? (
          <p className="text-xs leading-relaxed text-muted-foreground" style={supportingFont}>
            {note}
          </p>
        ) : null}
      </div>
      {children}
    </section>
  );
}

/** What the user can try for a machine that is not connected, in plain words. */
function problemHint(row: Machine): string {
  if (row.mismatch)
    return `This Mac runs Tabs ${row.mismatch.clientVersion} and ${row.label} runs ${row.mismatch.serverVersion}. Update Tabs on ${row.label} so the two match.`;
  if (row.kind === "ssh" || row.kind === "t3")
    return "Check that the machine is awake and reachable over SSH, then try again.";
  if (row.kind === "relay") return "Check your internet connection, then try again.";
  return "Check that the machine is awake and on the same network or Tailscale, then try again.";
}

/** The version line for a machine, from what it actually reported. */
export function versionLine(row: Machine): string {
  if (row.mismatch)
    return `Runs Tabs ${row.mismatch.serverVersion}, this Mac runs ${row.mismatch.clientVersion}`;
  if (row.version) return `${row.kind === "t3" ? "T3 Code" : "Tabs"} ${row.version}`;
  return row.connected ? "Version not reported" : "Version unknown until it connects";
}

/** The reason a machine needs attention: its real error, or the version skew, or a plain hint. */
export function ReasonText({ row }: { row: Machine }) {
  if (row.state === "connected" || row.state === "connecting") return null;
  const headline =
    row.error ??
    (row.mismatch
      ? row.mismatch.hint
      : row.state === "offline"
        ? "Not connected right now."
        : null);
  return (
    <div className="flex min-w-0 flex-col gap-0.5 wrap-anywhere text-xs" style={supportingFont}>
      {headline ? (
        <p className={row.error ? "text-destructive" : "text-foreground"}>{headline}</p>
      ) : null}
      <p className="text-muted-foreground">{problemHint(row)}</p>
    </div>
  );
}

export function StatusActions({
  row,
  onReconnect,
}: {
  row: Machine;
  onReconnect: (id: string) => Promise<void>;
}) {
  const busy = row.state === "connecting";
  return (
    <div className="flex max-w-full flex-wrap items-center gap-2">
      {row.kind !== "t3" ? <EnvironmentTriageButton environmentId={row.id} /> : null}
      {row.isThisMac ? null : (
        <Button
          size="xs"
          variant={row.state === "problem" || row.state === "offline" ? "default" : "outline"}
          disabled={busy}
          aria-busy={busy}
          aria-label={`${row.connected ? "Reconnect" : row.state === "problem" ? "Try again with" : "Connect to"} ${row.label}`}
          onClick={() => void onReconnect(row.id)}
        >
          {busy ? <LoaderCircleIcon className="animate-spin" aria-hidden="true" /> : null}
          {busy
            ? "Connecting…"
            : row.connected
              ? "Reconnect"
              : row.state === "problem"
                ? "Try again"
                : "Connect"}
        </Button>
      )}
    </div>
  );
}

export function NoMachines() {
  return (
    <div className="mx-auto flex max-w-sm flex-col gap-2 py-10 text-center">
      <h3 className="text-sm font-medium text-foreground" style={sectionFont}>
        Only this Mac so far
      </h3>
      <p className="text-xs leading-relaxed text-muted-foreground" style={supportingFont}>
        Add another machine on this page. Its status, any error and a way to retry will show up
        here.
      </p>
    </div>
  );
}

/* ───────── load balancing ───────── */

export function WeightInput({
  id,
  descriptionId,
  value: priority,
  onChange,
  className,
}: {
  id: string;
  descriptionId: string;
  value: number;
  onChange: (value: number) => void;
  className?: string;
}) {
  // Typing edits a draft; the setting is written once, on Enter or when the field loses focus.
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) return;
    const value = Number(draft);
    setDraft(null);
    if (draft.trim() !== "" && Number.isFinite(value) && Math.round(value) !== priority)
      onChange(value);
  };
  return (
    <Input
      id={id}
      type="number"
      inputMode="numeric"
      min={0}
      max={100}
      className={cn(
        "w-20 tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none",
        className,
      )}
      aria-describedby={descriptionId}
      value={draft ?? String(priority)}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") commit();
        if (event.key === "Escape") setDraft(null);
      }}
    />
  );
}

/** Odds for the next ten new conversations. Selection is a weighted random pick, so these are expected counts. */
export function NextTen({ machines }: { machines: readonly BalanceMachine[] }) {
  const live = machines.filter((m) => m.nextTen > 0);
  if (live.length === 0)
    return (
      <p className="text-xs text-muted-foreground" style={supportingFont}>
        Every routing priority is 0. Choose a machine in the composer or raise a priority.
      </p>
    );
  return (
    <div className="flex flex-col gap-2">
      <ul className="flex flex-wrap gap-x-5 gap-y-1 text-sm" style={supportingFont}>
        {live.map((m) => (
          <li key={m.id} className="min-w-0 wrap-anywhere tabular-nums">
            <span className="text-foreground">{m.nextTen}</span>{" "}
            <span className="text-muted-foreground">of 10 on {m.label}</span>
          </li>
        ))}
      </ul>
      <p className="text-xs text-muted-foreground" style={supportingFont}>
        These are estimates based on each machine’s routing priority. The actual split can vary.
      </p>
    </div>
  );
}

/** Text that flips like a departures-board flap when its value really changes. */
export function Flap({ value, className }: { value: string; className?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const first = useRef(true);
  const { active, seconds } = useSurfaceMotionSettings();
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (!active || !ref.current) return;
    const tween = gsap.fromTo(
      ref.current,
      { rotationX: -90, opacity: 0, transformPerspective: 300, transformOrigin: "50% 0%" },
      {
        rotationX: 0,
        opacity: 1,
        duration: seconds(0.2),
        ease: "power2.out",
        clearProps: "transform,opacity",
      },
    );
    return () => {
      tween.kill();
    };
  }, [value, active, seconds]);
  return (
    <span ref={ref} className={cn("inline-block", className)}>
      {value}
    </span>
  );
}

import { cn } from "~/lib/utils";
import { metaFont } from "./fonts";

/** One vocabulary for how a machine is doing, shared by the overview, the add flow and the status board. */
export type MachineState = "connected" | "connecting" | "update" | "problem" | "offline";

export function stateLabel(state: MachineState): string {
  switch (state) {
    case "connected":
      return "Connected";
    case "connecting":
      return "Connecting";
    case "update":
    case "problem":
      return "Needs attention";
    case "offline":
      return "Offline";
  }
}

const DOT: Record<MachineState, string> = {
  connected: "bg-success",
  connecting: "bg-warning animate-pulse motion-reduce:animate-none",
  update: "bg-warning",
  problem: "bg-destructive",
  offline: "bg-muted-foreground/40",
};

export function StatusDot({ state, className }: { state: MachineState; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn("inline-block size-2 shrink-0 rounded-full", DOT[state], className)}
    />
  );
}

/** The dot and the word for a machine's state. */
export function StatusLabel({ state }: { state: MachineState }) {
  return (
    <span
      className="inline-flex items-center gap-1.5 text-xs text-muted-foreground"
      style={metaFont}
    >
      <StatusDot state={state} className="size-1.5" />
      {stateLabel(state)}
    </span>
  );
}

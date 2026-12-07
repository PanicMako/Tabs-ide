import { ChevronDownIcon } from "lucide-react";
import { useId, useMemo, useRef, useState } from "react";

import { Button } from "~/components/ui/button";
import { Skeleton } from "~/components/ui/skeleton";
import { Switch } from "~/components/ui/switch";
import { toastManager } from "~/components/ui/toast";
import { DEFAULT_LOAD_BALANCING_WEIGHT } from "~/lib/loadBalancing";
import { useSurfaceMotionSettings } from "~/panelAnimations";
import { cn } from "~/lib/utils";

import { supportingFont } from "./fonts";
import { StatusDot, stateLabel, type MachineState } from "./connectionState";
import {
  Flap,
  Folio,
  NextTen,
  NoMachines,
  ReasonText,
  StatusActions,
  WeightInput,
  versionLine,
} from "./statusParts";
import { takesNewConversations, useLoadBalancing } from "./useLoadBalancing";
import { KIND_LABEL, type MachinesController } from "./useMachines";
const COLUMNS =
  "grid-cols-[minmax(0,1fr)_auto] @min-[34rem]:grid-cols-[minmax(0,1.15fr)_minmax(7rem,0.7fr)_minmax(0,1.4fr)_1rem]";

const STATE_TEXT: Record<MachineState, string> = {
  connected: "text-foreground",
  connecting: "text-warning",
  update: "text-warning",
  problem: "text-destructive",
  offline: "text-muted-foreground",
};

function BoardSkeleton() {
  return (
    <div className="flex flex-col divide-y divide-border/60" aria-busy="true">
      <span className="sr-only" role="status">
        Reading machines
      </span>
      {[0, 1].map((index) => (
        <div key={index} className={cn("grid items-start gap-x-4 gap-y-3 px-3 py-4", COLUMNS)}>
          <div className="flex flex-col gap-1.5">
            <Skeleton className="h-3.5 w-24 max-w-full" />
            <Skeleton className="h-3 w-14 max-w-full" />
          </div>
          <Skeleton className="h-3.5 w-20 max-w-full" />
          <Skeleton className="h-3.5 w-32 max-w-full" />
          <Skeleton className="ml-auto size-3.5" />
        </div>
      ))}
    </div>
  );
}

/** Which machines take new conversations right now, and why not when one does not. */
export function MachineStatus({ machines: controller }: { machines: MachinesController }) {
  const loaded = !controller.loading;
  const machines = useMemo(
    () => controller.machines.filter((machine) => machine.kind !== "linked"),
    [controller.machines],
  );
  const balance = useLoadBalancing();
  const { active, seconds } = useSurfaceMotionSettings();
  const [open, setOpen] = useState<string | null>(null);
  // Rows keep their detail mounted after the first open so the close can animate too.
  const [seen, setSeen] = useState<ReadonlySet<string>>(new Set());
  const baseId = useId();
  const switchBusy = useRef(false);
  const duration = active ? seconds(0.16) : 0;

  const toggle = (id: string) => {
    setOpen((current) => (current === id ? null : id));
    setSeen((current) => (current.has(id) ? current : new Set(current).add(id)));
  };

  const setBalancing = async (checked: boolean) => {
    if (switchBusy.current) return;
    switchBusy.current = true;
    try {
      await balance.setEnabled(checked);
    } catch (error) {
      toastManager.add({
        type: "error",
        title: "Could not change balancing",
        description: error instanceof Error ? error.message : "The setting was not saved.",
      });
    } finally {
      switchBusy.current = false;
    }
  };

  const onlyThisMac = machines.every((m) => m.isThisMac);

  return (
    <div
      className="@container flex flex-col gap-8"
      data-slot="remote-status"
      style={supportingFont}
    >
      <Folio
        title="Machine status"
        note="Check which machines are connected and where Tabs can send new conversations automatically. Open a row for details."
      >
        {!loaded ? (
          <BoardSkeleton />
        ) : (
          <div className="flex flex-col">
            <div
              className={cn(
                "hidden gap-x-4 border-b border-border/60 px-3 pb-2 text-xs font-medium text-muted-foreground @min-[34rem]:grid",
                COLUMNS,
              )}
              aria-hidden="true"
            >
              <span>Machine</span>
              <span>Connection</span>
              <span>Automatic routing</span>
              <span />
            </div>
            <ul className="divide-y divide-border/60">
              {machines.map((row) => {
                const takes = takesNewConversations(row, balance);
                const priority =
                  row.kind !== "t3" && balance.enabled ? balance.storedWeight(row.id) : null;
                const expanded = open === row.id;
                const panelId = `${baseId}-${row.id}`;
                const machineDetail =
                  row.error ?? (row.isThisMac ? "Local machine" : KIND_LABEL[row.kind]);
                return (
                  <li key={row.id} className={cn(expanded && "bg-secondary/30")}>
                    <button
                      type="button"
                      aria-expanded={expanded}
                      aria-controls={panelId}
                      aria-label={`${row.label}, ${stateLabel(row.state)}, ${
                        takes.yes
                          ? "included in automatic routing"
                          : "excluded from automatic routing"
                      }, ${takes.why}`}
                      onClick={() => toggle(row.id)}
                      className={cn(
                        "grid w-full items-start gap-x-4 gap-y-3 rounded-none! px-3 py-4 text-left text-sm leading-5 outline-none transition-colors hover:bg-secondary/50 focus-visible:bg-secondary/60 focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset",
                        COLUMNS,
                      )}
                    >
                      <span className="min-w-0">
                        <span
                          className="block truncate font-semibold text-foreground"
                          title={row.label}
                        >
                          {row.label}
                        </span>
                        <span
                          className={cn(
                            "mt-0.5 block truncate text-xs leading-4",
                            row.error ? "text-destructive" : "text-muted-foreground",
                          )}
                          title={machineDetail}
                        >
                          {machineDetail}
                        </span>
                      </span>
                      <span
                        className={cn(
                          "flex min-w-0 items-center justify-end gap-2 @min-[34rem]:justify-start",
                          STATE_TEXT[row.state],
                        )}
                      >
                        <StatusDot state={row.state} />
                        <Flap value={stateLabel(row.state)} />
                      </span>
                      <span className="min-w-0">
                        <span className="text-foreground">
                          <span className="text-muted-foreground @min-[34rem]:hidden">
                            Automatic routing ·{" "}
                          </span>
                          {takes.yes ? "Included" : "Excluded"}
                        </span>
                        <span className="mt-0.5 block text-xs leading-4 text-muted-foreground">
                          {takes.why.charAt(0).toUpperCase() + takes.why.slice(1)}
                        </span>
                      </span>
                      <span className="flex h-5 items-center justify-end">
                        <ChevronDownIcon
                          aria-hidden="true"
                          className={cn(
                            "size-4 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none",
                            expanded && "rotate-180",
                          )}
                        />
                      </span>
                    </button>
                    <div
                      id={panelId}
                      role="region"
                      aria-label={`${row.label} details`}
                      aria-hidden={!expanded}
                      inert={!expanded}
                      className={cn(
                        "grid ease-out motion-reduce:transition-none",
                        expanded ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
                      )}
                      style={{
                        transitionProperty: "grid-template-rows, opacity",
                        transitionDuration: `${duration}s`,
                      }}
                    >
                      <div className="overflow-hidden">
                        {seen.has(row.id) ? (
                          <div className="mx-3 divide-y divide-border/60 border-t border-border/60">
                            <div className="flex flex-wrap items-start justify-between gap-3 py-4">
                              <div className="min-w-0 flex-[1_1_12rem] space-y-1 wrap-anywhere">
                                <h4 className="text-sm font-medium text-foreground">
                                  Connection details
                                </h4>
                                <ReasonText row={row} />
                                {row.version || row.mismatch ? (
                                  <p className="text-xs text-muted-foreground">
                                    {versionLine(row)}
                                  </p>
                                ) : null}
                              </div>
                              <StatusActions row={row} onReconnect={controller.connect} />
                            </div>
                            {priority !== null ? (
                              <div className="flex flex-wrap items-center justify-between gap-3 py-4">
                                <div className="min-w-0 space-y-1 sm:flex-1">
                                  <label
                                    htmlFor={`${panelId}-priority`}
                                    className="text-sm font-medium text-foreground"
                                  >
                                    Routing priority
                                  </label>
                                  <p
                                    id={`${panelId}-priority-help`}
                                    className="max-w-prose text-xs leading-relaxed text-muted-foreground"
                                  >
                                    Use a number from 0 to 100. Higher priorities make Tabs pick
                                    this machine more often. Set it to 0 to leave it out of
                                    automatic routing.
                                  </p>
                                </div>
                                <div className="flex flex-wrap items-center gap-2">
                                  <WeightInput
                                    id={`${panelId}-priority`}
                                    descriptionId={`${panelId}-priority-help`}
                                    value={priority}
                                    onChange={(value) => balance.setWeight(row.id, value)}
                                  />
                                  {priority === 0 ? (
                                    <Button
                                      size="xs"
                                      variant="outline"
                                      onClick={() =>
                                        balance.setWeight(row.id, DEFAULT_LOAD_BALANCING_WEIGHT)
                                      }
                                    >
                                      Restore default priority
                                    </Button>
                                  ) : null}
                                </div>
                              </div>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
            {onlyThisMac ? <NoMachines /> : null}
          </div>
        )}
      </Folio>
      {loaded ? (
        <Folio title="Load balancing">
          <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-6 gap-y-1">
            <label
              htmlFor={`${baseId}-balance`}
              className="text-sm font-medium leading-5 text-foreground"
            >
              Choose the machine for me
            </label>
            <Switch
              id={`${baseId}-balance`}
              aria-describedby={`${baseId}-balance-description`}
              checked={balance.enabled}
              disabled={!balance.available && !balance.enabled}
              onCheckedChange={(checked) => void setBalancing(Boolean(checked))}
            />
            <p
              id={`${baseId}-balance-description`}
              className="text-xs leading-relaxed text-muted-foreground"
              style={supportingFont}
            >
              {balance.available
                ? "Let Tabs choose among connected Tabs machines for new conversations. Open a machine’s details to adjust its priority when balancing is on."
                : "Connect at least two Tabs machines to use automatic routing. You can still choose a machine in the composer."}
            </p>
          </div>
          {balance.enabled && balance.available ? <NextTen machines={balance.machines} /> : null}
        </Folio>
      ) : null}
    </div>
  );
}

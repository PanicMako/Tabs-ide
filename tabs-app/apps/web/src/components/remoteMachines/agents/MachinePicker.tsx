import { AtSignIcon, CheckIcon, LoaderCircleIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  COMPOSER_CYCLE_HOST_EVENT,
  nextComposerMachine,
} from "~/components/BranchToolbarEnvironmentSelector";
import { toastManager } from "~/components/ui/toast";
import { cn } from "~/lib/utils";
import { Presence } from "./Presence";
import type { Project } from "~/types";
import { registerMachineMentions } from "./mentionRegistry";
import {
  committedMention,
  mentionNames,
  mentionRouteWarning,
  resolveMention,
  resolveTrailingMention,
  trailingMention,
} from "./routing";
import type { FleetMachineStatus } from "./fleet";
import { useComposerRouting, type MachinePickerProps } from "./useComposerRouting";

interface MenuEntry {
  readonly key: string;
  readonly name: string;
  readonly label: string;
  readonly note: string;
  readonly status: "connected" | "offline" | "error" | null;
  readonly target: Project | null;
  readonly current: boolean;
}

const STATUS_LABEL: Record<FleetMachineStatus, string> = {
  connected: "Connected",
  offline: "Not connected",
  error: "Connection problem",
};

function StatusDot({ status }: { status: FleetMachineStatus }) {
  return (
    <span
      role="img"
      aria-label={STATUS_LABEL[status]}
      className={cn(
        "inline-block size-1.5 shrink-0 rounded-full",
        status === "connected" && "bg-success",
        status === "error" && "bg-destructive",
        status === "offline" && "bg-muted-foreground/40",
      )}
    />
  );
}

/**
 * @machine: type `@` and a name at the end of your message to choose where it runs. The
 * options are the real machines (and `@auto`, which takes the best-ranked one). A finished
 * `@name` (followed by a space, or Escape, or sent as the last word) sets the route and is removed
 * from the message.
 */
export default function MachinePicker(props: MachinePickerProps) {
  const {
    options,
    ranked,
    current,
    disabled,
    disabledReason,
    pending,
    choose,
    prompt,
    machineCount,
    machines,
    stripMention,
  } = useComposerRouting(props);
  const [pinned, setPinned] = useState(false);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const mention = trailingMention(prompt);
  const committed = committedMention(prompt);
  if (mention === null && dismissed !== null) setDismissed(null);
  const open = !disabled && (pinned || (mention !== null && dismissed !== mention.toLowerCase()));
  const names = useMemo(() => mentionNames(machines), [machines]);

  const entries = useMemo<MenuEntry[]>(() => {
    const all: MenuEntry[] = [
      {
        key: "auto",
        name: "auto",
        label: "Best machine now",
        note: ranked[0] ? `now: ${ranked[0].machine.label}` : "no machine is free",
        status: null,
        target: ranked[0]?.project ?? null,
        current: false,
      },
      ...machines.map((machine): MenuEntry => {
        const route = ranked.find((entry) => entry.machine.environmentId === machine.environmentId);
        return {
          key: machine.environmentId,
          name: names.get(machine.environmentId) ?? machine.label,
          label: machine.label,
          note:
            route?.reasons.join(", ") ??
            (machine.status === "connected"
              ? "does not have this project"
              : machine.status === "error"
                ? "needs attention"
                : "offline"),
          status: machine.status,
          target: route?.project ?? null,
          current: machine.environmentId === props.project.environmentId,
        };
      }),
    ];
    const query = mention?.toLowerCase();
    return query ? all.filter((entry) => entry.name.startsWith(query)) : all;
  }, [machines, names, ranked, mention, props.project.environmentId]);

  // Applies a finished `@name`: sets the route and removes the word so it is never sent.
  const apply = (name: string) => {
    const route = resolveMention(name, machines, ranked);
    if (!route) return;
    if (route.choice) choose(route.choice.project);
    else {
      stripMention();
      const warning = mentionRouteWarning(route);
      if (warning) toastManager.add({ type: "warning", ...warning });
    }
  };
  const applyRef = useRef(apply);
  applyRef.current = apply;

  // While usable, tell the composer which `@words` are machines (no file menu for them) and how
  // to resolve a trailing one when the message is sent.
  const sendResolver = (text: string) => {
    const resolved = resolveTrailingMention(text, machines, ranked);
    if (!resolved) return null;
    return {
      text: resolved.text,
      target: resolved.route.choice?.project ?? null,
      warning: mentionRouteWarning(resolved.route),
    };
  };
  const sendResolverRef = useRef(sendResolver);
  sendResolverRef.current = sendResolver;
  const mentionList = [...names.values()].join("\n");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes the picker's machine names to the composer
  useEffect(() => {
    if (disabled || !current) return;
    return registerMachineMentions({
      names: mentionList ? mentionList.split("\n") : [],
      resolve: (text) => sendResolverRef.current(text),
    });
  }, [disabled, current, mentionList]);

  // The "cycle machine" shortcut moves to the next machine that has this project.
  const cycleRef = useRef(() => {});
  cycleRef.current = () => {
    const target = nextComposerMachine(options, props.project.environmentId)?.project;
    if (target && !disabled) choose(target, { keepPrompt: true });
  };
  useEffect(() => {
    const listener = () => cycleRef.current();
    window.addEventListener(COMPOSER_CYCLE_HOST_EVENT, listener);
    return () => window.removeEventListener(COMPOSER_CYCLE_HOST_EVENT, listener);
  }, []);

  // A word finished with a space becomes the route (once per word).
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- turns a typed @name into the route and clears it from the draft
  useEffect(() => {
    if (committed && !disabled) applyRef.current(committed);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [committed]);

  // Escape closes the menu; if the word is already a whole machine name, it is applied.
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setPinned(false);
      if (mention !== null) {
        setDismissed(mention.toLowerCase());
        applyRef.current(mention);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, mention]);

  if (machineCount < 2 || !current) return null;
  const currentName = names.get(current.environmentId) ?? current.label;
  return (
    <div className="flex min-w-0 flex-col gap-1.5" data-slot="at-machine">
      <div className="flex min-w-0 items-center gap-1.5">
        <button
          type="button"
          disabled={disabled}
          aria-expanded={open}
          aria-haspopup="listbox"
          aria-label="Run on machine"
          aria-description={`Runs on ${current.label}`}
          onClick={() => setPinned((value) => !value)}
          title={disabledReason ?? `Runs on ${current.label}. Choose another machine, or type @`}
          className="inline-flex h-7 min-w-0 max-w-full items-center gap-1.5 rounded-full px-3 text-[12px] text-muted-foreground outline-none transition-colors hover:bg-secondary hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60 aria-expanded:bg-accent aria-expanded:text-foreground [font-family:var(--font-mono)]"
        >
          {pending ? (
            <LoaderCircleIcon aria-hidden="true" className="size-3 shrink-0 animate-spin" />
          ) : (
            <AtSignIcon aria-hidden="true" className="size-3 shrink-0" />
          )}
          <span className="truncate">{currentName}</span>
        </button>
        {!open && !disabled ? (
          <span className="hidden text-[11px] text-muted-foreground/70 sm:inline [font-family:var(--font-supporting)]">
            or end your message with @
          </span>
        ) : null}
      </div>
      <Presence
        open={open}
        role="listbox"
        ariaLabel="Run on machine"
        className="flex max-h-24 min-w-0 flex-wrap items-center gap-1 overflow-y-auto custom-scrollbar"
      >
        {entries.length === 0 ? (
          <span className="px-2 text-[11.5px] text-muted-foreground [font-family:var(--font-supporting)]">
            No machine named @{mention}. Try @auto.
          </span>
        ) : null}
        {entries.map((entry) => (
          <button
            key={entry.key}
            type="button"
            role="option"
            aria-selected={entry.current}
            disabled={!entry.target}
            title={`${entry.label}: ${entry.note}`}
            onClick={() => {
              setPinned(false);
              if (entry.target) choose(entry.target);
            }}
            className={cn(
              "inline-flex h-7 min-w-0 max-w-full items-center gap-1.5 rounded-full border border-border px-3 text-[11.5px] outline-none transition-colors hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 [font-family:var(--font-mono)]",
              entry.current && "bg-accent",
            )}
          >
            {entry.status ? <StatusDot status={entry.status} /> : null}
            <span className="shrink-0">@{entry.name}</span>
            <span className="truncate text-[10.5px] text-muted-foreground [font-family:var(--font-supporting)]">
              {entry.note}
            </span>
            {entry.current ? <CheckIcon aria-hidden="true" className="size-3 shrink-0" /> : null}
          </button>
        ))}
      </Presence>
    </div>
  );
}

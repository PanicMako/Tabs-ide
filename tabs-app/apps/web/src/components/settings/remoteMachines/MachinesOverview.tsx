import { ArrowLeftIcon, LoaderCircleIcon, PlusIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { PERSONAL_PROFILE_ID } from "~/connection/customerProfiles";
import { useCustomerProfiles } from "~/state/customerProfiles";
import { Button } from "~/components/ui/button";
import { MotionEnter } from "~/components/ui/motion-enter";
import { Skeleton } from "~/components/ui/skeleton";
import { cn } from "~/lib/utils";
import { useSurfaceMotionSettings } from "~/panelAnimations";
import { metaFont, rowFont, supportingFont } from "./fonts";
import { StatusLabel } from "./connectionState";
import {
  KIND_EXPLAINER,
  KIND_LABEL,
  useMachineWork,
  type Machine,
  type MachineKind,
  type MachinesController,
  type MachineProject,
  type MachineThread,
} from "./useMachines";

type MachinesSection = "add" | "host" | "status";

const stroke = {
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.4,
  strokeLinecap: "round",
  strokeLinejoin: "round",
} as const;

/** Line-art glyph for a machine, in the current ink. */
function MachineGlyph({
  kind,
  className,
}: {
  readonly kind: MachineKind;
  readonly className?: string;
}) {
  return (
    <svg viewBox="0 0 48 48" className={className} aria-hidden="true" {...stroke}>
      {kind === "ssh" || kind === "t3" ? (
        <>
          <rect x="9" y="8" width="30" height="13" rx="3" />
          <rect x="9" y="27" width="30" height="13" rx="3" />
          <path d="M14 14.5h.01M14 33.5h.01M21 14.5h12M21 33.5h12" />
        </>
      ) : kind === "relay" || kind === "linked" ? (
        <path d="M15 35h19a7 7 0 0 0 .8-13.95A10 10 0 0 0 15.5 19.6 7.7 7.7 0 0 0 15 35Z" />
      ) : (
        <>
          <rect x="10" y="10" width="28" height="19" rx="2.5" />
          <path d="M5 35h38l-3 3H8z" />
        </>
      )}
    </svg>
  );
}

function plural(n: number, one: string, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}

function MachineActions({
  machine,
  work,
  ctrl,
}: {
  readonly machine: Machine;
  readonly work: MachineWork;
  readonly ctrl: MachinesController;
}) {
  const personal = useCustomerProfiles().activeId === PERSONAL_PROFILE_ID;
  const busy = ctrl.busy[machine.id];
  const check = ctrl.checks[machine.id];
  const canCheck = machine.connected;
  const running = work.threads.filter((thread) => thread.running).length;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {machine.saved && !machine.connected ? (
        <Button size="sm" disabled={!!busy} onClick={() => void ctrl.connect(machine.id)}>
          {busy === "connecting" ? <LoaderCircleIcon className="animate-spin" /> : null}
          {busy === "connecting"
            ? "Connecting…"
            : machine.state === "problem"
              ? "Retry"
              : "Connect"}
        </Button>
      ) : null}
      {machine.saved && machine.connected ? (
        <Button
          size="sm"
          variant="outline"
          onClick={() => void ctrl.disconnect(machine.id, running)}
        >
          Disconnect
        </Button>
      ) : null}
      {canCheck ? (
        <Button
          size="sm"
          variant="outline"
          disabled={check?.state === "checking"}
          onClick={() => void ctrl.checkVersions(machine)}
        >
          {check?.state === "checking" ? <LoaderCircleIcon className="animate-spin" /> : null}
          Check versions
        </Button>
      ) : null}
      {personal && machine.saved ? (
        <Button
          size="sm"
          variant="ghost"
          disabled={!!busy}
          onClick={() => void ctrl.remove(machine, work.projects.length)}
        >
          {busy === "removing" ? "Removing…" : "Remove"}
        </Button>
      ) : null}
    </div>
  );
}

function VersionResult({
  machine,
  ctrl,
}: {
  readonly machine: Machine;
  readonly ctrl: MachinesController;
}) {
  const check = ctrl.checks[machine.id];
  if (!check) return null;
  return (
    <div className="space-y-1 text-xs text-muted-foreground" style={supportingFont} role="status">
      {check.state === "checking" ? <p>Reading installed tool versions…</p> : null}
      {check.state === "error" ? <p className="text-destructive">{check.error}</p> : null}
      {check.lines.map((line) => (
        <p key={line}>{line}</p>
      ))}
      {check.policy ? <p>{check.policy}</p> : null}
    </div>
  );
}

function AreaLinks({ onNavigate }: { readonly onNavigate: (section: MachinesSection) => void }) {
  const personal = useCustomerProfiles().activeId === PERSONAL_PROFILE_ID;
  const links = [
    {
      label: "This Mac's access",
      area: "host" as const,
      text: "Let another device in",
      note: "Make a pairing code and choose who may reach this Mac.",
    },
    {
      label: "Status & balance",
      area: "status" as const,
      text: "Connection health",
      note: "See errors and spread work across machines.",
    },
  ];
  return (
    <ul className="divide-y divide-border border-y border-border">
      {links
        .filter((link) => personal || link.area !== "host")
        .map((link) => (
          <li key={link.label}>
            <button
              type="button"
              onClick={() => onNavigate(link.area)}
              className="flex w-full items-baseline justify-between gap-4 py-3 text-left"
            >
              <span>
                <span className="block text-sm text-foreground" style={rowFont}>
                  {link.text}
                </span>
                <span className="block text-xs text-muted-foreground" style={supportingFont}>
                  {link.note}
                </span>
              </span>
              <span className="text-xs text-muted-foreground" style={metaFont}>
                {link.label}
              </span>
            </button>
          </li>
        ))}
    </ul>
  );
}

interface MachineWork {
  readonly projects: readonly MachineProject[];
  readonly threads: readonly MachineThread[];
}
const NO_WORK: MachineWork = { projects: [], threads: [] };

const CARD_HEIGHT = "h-[404px]";
const FOCUS = "outline-none focus-visible:ring-2 focus-visible:ring-ring";
const face =
  "absolute inset-0 flex flex-col rounded-surface border bg-card p-6 [backface-visibility:hidden]";
const LABEL = "text-[10px] uppercase tracking-widest text-muted-foreground";
const MAX_PROJECTS = 3;

function checkedStamp(check: MachinesController["checks"][string] | undefined) {
  if (!check) return "Versions not checked yet";
  if (check.state === "checking") return "Checking versions…";
  if (check.state === "error") return "Last version check failed";
  return `Versions checked ${new Date(check.at).toLocaleDateString()}`;
}

function Fact({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-1.5">
      <dt className="shrink-0 text-xs text-muted-foreground" style={metaFont}>
        {label}
      </dt>
      <dd className="min-w-0 truncate text-right text-xs tabular-nums" style={metaFont}>
        {children}
      </dd>
    </div>
  );
}

function PassportCard({
  m,
  work,
  ctrl,
}: {
  readonly m: Machine;
  readonly work: MachineWork;
  readonly ctrl: MachinesController;
}) {
  const { active, seconds } = useSurfaceMotionSettings();
  const [flipped, setFlipped] = useState(false);
  const turnOverRef = useRef<HTMLButtonElement>(null);
  const turnBackRef = useRef<HTMLButtonElement>(null);
  const mounted = useRef(false);
  const busy = ctrl.busy[m.id];
  const check = ctrl.checks[m.id];
  const running = work.threads.filter((thread) => thread.running).length;
  const canConnect = !!m.saved && !m.connected && m.state !== "connecting";

  // Move focus with the card so keyboard users land on the face they can now use.
  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    (flipped ? turnBackRef : turnOverRef).current?.focus({ preventScroll: true });
  }, [flipped]);

  const flipSeconds = seconds(0.45);
  const fadeSeconds = 0.15;
  const faceStyle = (hidden: boolean) =>
    active
      ? undefined
      : {
          opacity: hidden ? 0 : 1,
          transition: `opacity ${fadeSeconds}s linear`,
        };

  return (
    <MotionEnter
      role="group"
      aria-label={m.label}
      className={cn("w-full [perspective:1200px]", CARD_HEIGHT)}
      onKeyDown={(event) => {
        if (event.key === "Escape" && flipped) {
          event.stopPropagation();
          setFlipped(false);
        }
      }}
    >
      <div
        className="relative size-full [transform-style:preserve-3d]"
        style={
          active
            ? {
                transform: flipped ? "rotateY(180deg)" : "none",
                transition: `transform ${flipSeconds}s cubic-bezier(0.3, 1, 0.42, 1)`,
              }
            : undefined
        }
      >
        <div className={face} inert={flipped} style={faceStyle(flipped)}>
          <div className="flex items-start justify-between">
            <MachineGlyph kind={m.kind} className="size-10" />
            <span className={LABEL} style={metaFont}>
              {KIND_LABEL[m.kind]}
            </span>
          </div>
          <h3
            className="mt-4 truncate text-2xl tracking-tight"
            style={{ fontFamily: "var(--font-section, var(--font-sans))" }}
            title={m.label}
          >
            {m.label}
          </h3>
          <dl className="mt-2 divide-y divide-border border-y border-border">
            <Fact label="System">{m.platform ?? "Not reported"}</Fact>
            <Fact label="Server">{m.version ?? "Not reported"}</Fact>
            <Fact label="Status">
              <StatusLabel state={m.state} />
            </Fact>
            <Fact label="Conversations">
              {m.kind === "linked"
                ? "Not shown"
                : !m.connected
                  ? "Unavailable"
                  : work.threads.length === 0
                    ? "None"
                    : running > 0
                      ? `${work.threads.length} · ${running} running`
                      : String(work.threads.length)}
            </Fact>
          </dl>
          {m.error ? (
            <p
              className="mt-3 line-clamp-2 wrap-anywhere text-xs text-destructive"
              style={supportingFont}
              title={m.error}
            >
              {m.error}
            </p>
          ) : null}
          <p className={cn("mt-4", LABEL)} style={metaFont}>
            Projects
          </p>
          <ul className="mt-1 divide-y divide-border overflow-hidden">
            {work.projects.slice(0, MAX_PROJECTS).map((p) => (
              <li key={p.id} className="truncate py-1 text-xs" style={rowFont} title={p.cwd}>
                {p.name}
              </li>
            ))}
            {work.projects.length > MAX_PROJECTS ? (
              <li className="py-1 text-xs text-muted-foreground tabular-nums" style={metaFont}>
                +{work.projects.length - MAX_PROJECTS} more
              </li>
            ) : null}
            {work.projects.length === 0 ? (
              <li className="py-1 text-xs text-muted-foreground" style={supportingFont}>
                {m.kind === "linked"
                  ? "Not listed for linked machines."
                  : m.connected
                    ? "No projects yet."
                    : "Connect to see its projects."}
              </li>
            ) : null}
          </ul>
          <div className="mt-auto flex items-center justify-between gap-2 pt-3">
            {canConnect ? (
              <Button size="xs" disabled={!!busy} onClick={() => void ctrl.connect(m.id)}>
                {busy === "connecting"
                  ? "Connecting…"
                  : m.state === "problem"
                    ? "Retry"
                    : "Connect"}
              </Button>
            ) : (
              <span />
            )}
            <Button
              ref={turnOverRef}
              size="xs"
              variant="ghost"
              aria-label={`Details and actions for ${m.label}`}
              aria-expanded={flipped}
              onClick={() => setFlipped(true)}
            >
              Details
            </Button>
          </div>
        </div>
        <div
          className={cn(face, active && "[transform:rotateY(180deg)]")}
          inert={!flipped}
          style={faceStyle(!flipped)}
        >
          <div className="flex items-center gap-2">
            <Button
              ref={turnBackRef}
              size="icon-xs"
              variant="ghost"
              aria-label={`Back to ${m.label}`}
              onClick={() => setFlipped(false)}
            >
              <ArrowLeftIcon />
            </Button>
            <h3 className="min-w-0 truncate text-sm" style={rowFont} title={m.label}>
              {m.label}
            </h3>
          </div>
          <div className="mt-3 min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
            <p className="text-xs text-muted-foreground" style={supportingFont}>
              {KIND_EXPLAINER[m.kind]}
            </p>
            {m.error ? (
              <p
                role="alert"
                className="wrap-anywhere text-xs text-destructive"
                style={supportingFont}
              >
                {m.error}
              </p>
            ) : null}
            <dl className="divide-y divide-border border-y border-border">
              {m.kind !== "this" ? (
                <Fact label="Machine ID">
                  <span style={{ fontFamily: "var(--font-mono)" }} title={m.id}>
                    {m.id}
                  </span>
                </Fact>
              ) : null}
              <Fact label="Versions">{checkedStamp(check)}</Fact>
            </dl>
            <MachineActions machine={m} work={work} ctrl={ctrl} />
            <VersionResult machine={m} ctrl={ctrl} />
          </div>
        </div>
      </div>
    </MotionEnter>
  );
}

function AddCard({
  ctrl,
  onAdd,
}: {
  readonly ctrl: MachinesController;
  readonly onAdd: () => void;
}) {
  const first = ctrl.remotes.length === 0;
  return (
    <button
      type="button"
      onClick={onAdd}
      className={cn(
        "flex w-full flex-col items-center justify-center gap-3 rounded-surface border border-dashed p-6 text-muted-foreground transition-colors hover:bg-secondary/40 hover:text-foreground",
        CARD_HEIGHT,
        FOCUS,
      )}
    >
      <PlusIcon className="size-6" aria-hidden="true" />
      <span className="text-sm text-foreground" style={rowFont}>
        Add a machine
      </span>
      <span className="max-w-[210px] text-center text-xs" style={supportingFont}>
        {first
          ? "Run agents on another computer and choose where each conversation goes. Only this Mac for now."
          : `You have ${plural(ctrl.machines.length, "machine")}. Add another and it gets its own card.`}
      </span>
    </button>
  );
}

function PassportSkeleton() {
  return (
    <div
      role="status"
      aria-label="Loading machines"
      className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,250px),1fr))] gap-4"
    >
      <Skeleton className={cn("w-full rounded-surface", CARD_HEIGHT)} />
      <Skeleton className={cn("hidden w-full rounded-surface sm:block", CARD_HEIGHT)} />
    </div>
  );
}

/** Settings, Remote Machines, Machines: every computer your agents can run on, one passport each. */
export function MachinesOverview({
  ctrl,
  onNavigate,
}: {
  readonly ctrl: MachinesController;
  readonly onNavigate: (section: MachinesSection) => void;
}) {
  const work = useMachineWork();
  const personal = useCustomerProfiles().activeId === PERSONAL_PROFILE_ID;
  if (ctrl.loading) return <PassportSkeleton />;
  return (
    <div className="space-y-10" data-slot="remote-overview">
      {personal && !ctrl.isDesktop && ctrl.remotes.length === 0 ? (
        <p className="text-xs text-muted-foreground" style={supportingFont}>
          Saved machines and SSH are managed in the Tabs desktop app. Remote links can be added
          here.
        </p>
      ) : null}
      <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,250px),1fr))] gap-4">
        {ctrl.machines.map((m) => (
          <PassportCard
            key={m.id}
            m={m}
            work={m.connected && m.kind !== "linked" ? (work.get(m.id) ?? NO_WORK) : NO_WORK}
            ctrl={ctrl}
          />
        ))}
        {personal ? <AddCard ctrl={ctrl} onAdd={() => onNavigate("add")} /> : null}
      </div>
      <AreaLinks onNavigate={onNavigate} />
    </div>
  );
}

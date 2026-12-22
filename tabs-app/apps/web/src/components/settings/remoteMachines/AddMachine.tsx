import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CircleIcon,
  InfoIcon,
  LinkIcon,
  LoaderCircleIcon,
  PlusIcon,
  ServerIcon,
  TerminalIcon,
  TriangleAlertIcon,
  type LucideIcon,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { MotionEnter } from "~/components/ui/motion-enter";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "~/components/ui/popover";
import { validateSshPort, validateSshTarget } from "~/connection/connectionInputValidation";
import { playScreenExit, restoreScreen } from "~/lib/motion";
import { useSurfaceMotionSettings } from "~/panelAnimations";
import { cn } from "~/lib/utils";
import {
  ADD_METHODS,
  describeAddress,
  describeSsh,
  detectPaste,
  findLikelyDuplicate,
  firstOpenStep,
  stagesFor,
  stepsFor,
  validateStep,
  type AddForm,
  type AddMethod,
  type AddMethodInfo,
  type AddStepId,
  type PasteDetection,
} from "./addLogic";
import { StatusLabel, stateLabel, type MachineState } from "./connectionState";
import { metaFont, monoFont, rowFont, sectionFont, supportingFont } from "./fonts";
import { Hint } from "./Hint";
import { useAddMachine, type AddMachineController } from "./useAddMachine";
import type { MachinesController } from "./useMachines";

const METHOD_ICON: Record<AddMethod, LucideIcon> = {
  link: LinkIcon,
  ssh: TerminalIcon,
  t3: ServerIcon,
};

const QUESTION: Record<Exclude<AddStepId, "ready">, string> = {
  method: "Choose how to connect",
  address: "Enter the remote address",
  code: "Enter the pairing code",
  access: "Choose what this device can do",
  host: "Enter the machine’s SSH address",
};

const LABEL: Record<Exclude<AddStepId, "method" | "ready">, string> = {
  address: "Address",
  code: "Pairing code",
  access: "Device access",
  host: "Machine",
};

const methodInfo = (method: AddMethod): AddMethodInfo =>
  ADD_METHODS.find((entry) => entry.id === method)!;

const accessLabel = (form: AddForm) =>
  form.peerManagement ? "Linked environments" : form.settingsAccess ? "Settings" : "Run threads";

/** The answer to one step, as the value in its checklist row. */
function answerOf(c: AddMachineController, step: AddStepId): string {
  const { form } = c;
  switch (step) {
    case "method": {
      const info = methodInfo(form.method);
      return `${info.name}`;
    }
    case "address":
      return form.address.trim();
    case "code":
      return "••••••••";
    case "access":
      return accessLabel(form);
    case "host":
      return `${form.host.trim()}${form.port !== "22" ? ` · port ${form.port}` : ""}`;
    default:
      return "";
  }
}

/** One full-width choice: a line above and below, an icon tile, a title, a sub-line, a chevron. */
function OptionRow({
  icon: Icon,
  title,
  sub,
  mono,
  selected,
  disabled,
  autoFocus,
  keyHint,
  onPick,
}: {
  icon?: LucideIcon;
  title: ReactNode;
  sub?: ReactNode;
  mono?: boolean;
  selected?: boolean;
  disabled?: boolean;
  autoFocus?: boolean;
  /** The number key that picks this row, shown quietly at the end. */
  keyHint?: string;
  onPick: () => void;
}) {
  return (
    <div className="border-b border-border py-1">
      <button
        type="button"
        data-slot="question-option"
        data-opt=""
        data-autofocus={autoFocus ? "" : undefined}
        aria-pressed={selected}
        disabled={disabled}
        onClick={onPick}
        className={cn(
          "flex w-full items-center gap-4 px-3 py-3 text-left transition-colors outline-none hover:bg-secondary focus-visible:bg-secondary disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent",
          selected && "bg-secondary",
        )}
      >
        {Icon ? (
          <span className="grid size-9 shrink-0 place-items-center rounded-[var(--radius-tile)] bg-secondary text-foreground">
            <Icon className="size-4" />
          </span>
        ) : null}
        <span className="min-w-0 flex-1">
          <span
            className="block break-words text-sm font-medium"
            style={mono ? monoFont : supportingFont}
          >
            {title}
          </span>
          {sub ? (
            <span
              className="mt-0.5 block break-words text-xs leading-relaxed text-muted-foreground"
              style={supportingFont}
            >
              {sub}
            </span>
          ) : null}
        </span>
        {keyHint && !disabled ? (
          <span
            aria-hidden="true"
            className="hidden w-4 shrink-0 text-center text-xs text-muted-foreground sm:block"
            style={metaFont}
          >
            {keyHint}
          </span>
        ) : null}
        {selected ? (
          <CheckIcon className="size-4 shrink-0 text-foreground" />
        ) : (
          <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" />
        )}
      </button>
    </div>
  );
}

function SetupHelp({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Popover>
      <PopoverTrigger
        aria-label={title}
        render={
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            className="text-muted-foreground hover:text-foreground"
          />
        }
      >
        <InfoIcon aria-hidden="true" />
      </PopoverTrigger>
      <PopoverPopup
        align="start"
        sideOffset={6}
        className="w-80"
        viewportClassName="px-4 py-4"
        style={supportingFont}
      >
        <PopoverTitle>{title}</PopoverTitle>
        <div className="mt-2 text-xs leading-relaxed text-muted-foreground">{children}</div>
      </PopoverPopup>
    </Popover>
  );
}

function PairingHelp() {
  return (
    <SetupHelp title="Find the pairing details">
      <ol className="list-decimal space-y-2 pl-5">
        <li>
          Open <strong>Tabs → Settings → Remote Machines → This Mac</strong>.
        </li>
        <li>
          Choose an address this device can reach. Use the local network at home or Tailscale when
          both devices are on the same tailnet.
        </li>
        <li>
          Under <strong>Pair a device</strong>, choose <strong>Make a pairing code</strong>.
        </li>
        <li>Copy the link and use it here, or enter the address and one-time code separately.</li>
      </ol>
    </SetupHelp>
  );
}

function PairingLinkEntry({ onUse }: { onUse: (detection: PasteDetection) => void }) {
  const id = useId();
  const [link, setLink] = useState("");
  const [invalid, setInvalid] = useState(false);
  return (
    <form
      className="grid gap-4 rounded-tile border border-border/70 bg-card/30 p-4 sm:p-5"
      style={supportingFont}
      onSubmit={(event) => {
        event.preventDefault();
        const detection = detectPaste(link, []);
        if (detection?.method !== "link" || !detection.patch.code) {
          setInvalid(true);
          event.currentTarget.querySelector("input")?.focus();
          return;
        }
        setLink("");
        onUse(detection);
      }}
    >
      <div>
        <div className="mb-1 flex items-center gap-1">
          <label className="text-sm font-semibold" htmlFor={id}>
            Pairing link
          </label>
          <PairingHelp />
        </div>
        <p id={`${id}-hint`} className="text-xs leading-relaxed text-muted-foreground">
          Paste the link from Tabs on the other computer to fill in the address and one-time code.
        </p>
      </div>
      <div className="grid items-center gap-2 @min-[24rem]/pairing:grid-cols-[minmax(0,1fr)_auto]">
        <Input
          id={id}
          className="min-w-0 flex-1"
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={link}
          placeholder="Paste the full pairing link"
          aria-invalid={invalid || undefined}
          aria-describedby={invalid ? `${id}-hint ${id}-error` : `${id}-hint`}
          onChange={(event) => {
            setLink(event.target.value);
            setInvalid(false);
          }}
        />
        <Button type="submit" className="justify-self-start">
          Use link
        </Button>
      </div>
      {invalid ? (
        <Hint id={`${id}-error`} tone="error" role="alert">
          Copy the full pairing link from the other computer. If you have an address and code
          separately, choose “Enter an address and code.”
        </Hint>
      ) : null}
    </form>
  );
}

/** An answered question, folded into one line with a way back to it. */
function DoneRow({
  label,
  value,
  disabled,
  onChange,
}: {
  label: string;
  value: string;
  disabled: boolean;
  onChange: () => void;
}) {
  return (
    <MotionEnter className="flex items-center gap-3 border-b border-border px-2 py-2.5">
      <CheckIcon className="size-4 shrink-0 text-success-foreground" />
      <span className="w-28 shrink-0 text-xs text-muted-foreground" style={supportingFont}>
        {label}
      </span>
      <span className="min-w-0 flex-1 truncate text-sm" style={monoFont} title={value}>
        {value}
      </span>
      <Button
        type="button"
        size="xs"
        variant="ghost"
        disabled={disabled}
        aria-label={`Change ${label.toLowerCase()}`}
        onClick={onChange}
      >
        Change
      </Button>
    </MotionEnter>
  );
}

/** Add a machine as a few plain questions. Each answer folds into a checklist you can edit. */
export function AddMachine({
  machines,
  waitingForPassword,
  onOpenMachines,
}: {
  machines: MachinesController;
  /** True while the SSH password dialog is waiting for an answer. */
  waitingForPassword: boolean;
  /** Switches to the Machines tab, for the link on the success screen. */
  onOpenMachines?: (() => void) | undefined;
}) {
  const c = useAddMachine({ isDesktop: machines.isDesktop, reload: machines.reload });
  const { applyPaste, setMethod, isDesktop, busy, form } = c;
  const [chosen, setChosen] = useState<AddMethod | null>(null);
  const [step, setStep] = useState<AddStepId>("method");
  /** How far down the questions the answers go. Editing an earlier one jumps back to here. */
  const [reached, setReached] = useState(0);
  const [tried, setTried] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const moving = useRef(false);
  const mounted = useRef(false);
  const motion = useSurfaceMotionSettings();
  const motionRef = useRef(motion);
  motionRef.current = motion;
  const doneId = c.phase.status === "done" ? c.phase.environmentId : null;

  const steps = useMemo(() => stepsFor(form.method, isDesktop), [form.method, isDesktop]);
  const index = steps.indexOf(step);
  const showError = tried ? validateStep(form, step) : null;

  /** Moves to a question with a quick exit and entrance. */
  const go = useCallback(
    (next: AddStepId, nextReached?: number) => {
      if (moving.current) return;
      const swap = () => {
        if (c.phase.status === "error") c.editAgain();
        setTried(false);
        setNote((current) => (next === "ready" || current === null ? current : null));
        setStep(next);
        if (nextReached !== undefined) setReached(nextReached);
        moving.current = false;
      };
      moving.current = true;
      const node = stage.current;
      const { active, seconds, profile } = motionRef.current;
      if (!node || !active) {
        swap();
        return;
      }
      void playScreenExit(node, { active, seconds, profile }).then(() => {
        swap();
        restoreScreen(node);
      });
    },
    [c],
  );

  // Focus the new question's input, first option or primary button once it has arrived.
  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    root.current?.querySelector<HTMLElement>("[data-autofocus]")?.focus();
  }, [step, doneId]);

  const reset = useCallback(() => {
    c.reset("link");
    setChosen(null);
    setReached(0);
    setNote(null);
    setTried(false);
    setStep("method");
  }, [c]);

  /** Answers the current question and moves on, or straight back to where the answers ended. */
  const advance = useCallback(
    (list: readonly AddStepId[], from: number, valid: (id: AddStepId) => boolean) => {
      const furthest = Math.max(reached, from + 1);
      const between = list.slice(from + 1, furthest + 1);
      const target =
        reached > from ? (between.find((id) => !valid(id)) ?? list[reached]!) : list[from + 1]!;
      go(target, Math.max(reached, list.indexOf(target)));
    },
    [go, reached],
  );

  const pickMethod = useCallback(
    (method: AddMethod) => {
      if (busy) return;
      const same = chosen === method;
      setMethod(method);
      setChosen(method);
      const list = stepsFor(method, isDesktop);
      if (same) {
        advance(list, 0, (id) => validateStep(form, id) === null);
        return;
      }
      go(list[1]!, 1);
    },
    [advance, busy, chosen, form, go, isDesktop, setMethod],
  );

  /** Reads a typed `ssh user@host -p 2222` into the host and port, once the person is done typing. */
  const tidyHost = useCallback((): AddForm => {
    if (step !== "host" || !/^ssh\s/i.test(form.host.trim())) return form;
    const detection = detectPaste(form.host, c.discovered);
    if (!detection || detection.method !== "ssh") return form;
    const patched = { ...form, ...detection.patch };
    c.setField("host", patched.host);
    if (detection.patch.port) c.setField("port", patched.port);
    setNote("Read the ssh command: host and port filled in.");
    return patched;
  }, [c, form, step]);

  const next = useCallback(() => {
    if (busy) return;
    const working = tidyHost();
    if (validateStep(working, step)) {
      setTried(true);
      requestAnimationFrame(() =>
        root.current?.querySelector<HTMLElement>("[aria-invalid=true]")?.focus(),
      );
      return;
    }
    advance(steps, index, (id) => validateStep(working, id) === null);
  }, [advance, busy, index, step, steps, tidyHost]);

  const back = useCallback(() => {
    if (busy || index <= 0) return;
    go(steps[index - 1]!);
  }, [busy, go, index, steps]);

  const applyConnectionDetails = useCallback(
    (detection: PasteDetection) => {
      const method = chosen === "t3" && detection.method === "ssh" ? "t3" : detection.method;
      // A link for a new address must bring its own code and permissions.
      const patch =
        method === "link"
          ? { code: "", settingsAccess: false, peerManagement: false, ...detection.patch }
          : detection.patch;
      applyPaste({ ...detection, patch }, method);
      setChosen(method);
      const target = firstOpenStep({ ...form, ...patch, method }, isDesktop);
      go(target, stepsFor(method, isDesktop).indexOf(target));
      if (target === "ready") {
        setNote(
          method === "link" ? "Address and pairing code filled in." : "SSH details filled in.",
        );
      }
    },
    [applyPaste, chosen, form, go, isDesktop],
  );

  // Paste anywhere on the page: a pairing link, SSH command or user@host fills the answers.
  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      const target = event.target as HTMLElement | null;
      const surface = root.current;
      if (!surface || !target || busy || doneId) return;
      if (!surface.contains(target) && target !== document.body) return;
      const text = event.clipboardData?.getData("text") ?? "";
      const detection = detectPaste(text, c.discovered);
      if (!detection) return;
      if (detection.method !== "link" && !isDesktop) return;
      const field = target instanceof HTMLInputElement ? target : null;
      if (field && field.value.length > 0) {
        const all = field.selectionStart === 0 && field.selectionEnd === field.value.length;
        if (!all) return;
      }
      if (field && (field.type === "password" || field.type === "number")) return;
      event.preventDefault();
      applyConnectionDetails(detection);
    };
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
  }, [busy, c.discovered, doneId, isDesktop, applyConnectionDetails]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    if (target.closest("[role=dialog]") || event.defaultPrevented) return;
    if ((event.key === "Escape" || (event.key === "ArrowLeft" && event.altKey)) && !doneId) {
      if (index > 0 && !busy) {
        event.preventDefault();
        event.stopPropagation();
        back();
      }
      return;
    }
    if (
      step === "method" &&
      !doneId &&
      !busy &&
      /^[1-3]$/.test(event.key) &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      !(target instanceof HTMLInputElement)
    ) {
      const picked = ADD_METHODS[Number(event.key) - 1];
      if (picked && !(picked.desktopOnly && !isDesktop)) {
        event.preventDefault();
        pickMethod(picked.id);
      }
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const options = Array.from(
      root.current?.querySelectorAll<HTMLElement>("[data-opt]:not(:disabled)") ?? [],
    ).filter((option) => option.getClientRects().length > 0);
    if (options.length === 0) return;
    const at = options.indexOf(target);
    if (at === -1) {
      if (target instanceof HTMLInputElement && event.key === "ArrowDown") {
        event.preventDefault();
        options[0]!.focus();
      }
      return;
    }
    event.preventDefault();
    const nextOption =
      event.key === "ArrowDown" ? options[(at + 1) % options.length] : options[at - 1];
    if (nextOption) nextOption.focus();
    else root.current?.querySelector<HTMLElement>("[data-flow-input]")?.focus();
  };

  const folded = doneId ? [] : steps.slice(0, Math.max(index, 0)).filter((id) => id !== "ready");
  const labelOf = (id: AddStepId) =>
    id === "method" ? "Connecting to" : LABEL[id as keyof typeof LABEL];
  const changeFolded = (id: AddStepId) => {
    if (busy) return;
    go(id);
  };
  /** Jumps to the question behind a failure, or the closest one this device has. */
  const jumpTo = (id: AddStepId) => {
    if (busy) return;
    go(
      steps.includes(id) && id !== "ready"
        ? id
        : (steps[Math.max(steps.length - 2, 0)] ?? "method"),
    );
  };
  const duplicate = useMemo(
    () => (doneId ? null : findLikelyDuplicate(form, machines.machines)),
    [doneId, form, machines.machines],
  );

  return (
    // oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- Escape and arrows move between the questions
    <div
      ref={root}
      className={cn(
        "@container grid gap-x-10 gap-y-6",
        chosen && step !== "method" && "xl:grid-cols-[minmax(0,1fr)_minmax(220px,270px)]",
      )}
      onKeyDown={onKeyDown}
    >
      <div className={cn("min-w-0 space-y-5", step !== "method" && "max-w-2xl")}>
        {chosen && step !== "method" && !doneId ? (
          <p className="flex flex-wrap gap-x-3 gap-y-1 text-sm" style={supportingFont}>
            <span className="font-medium">
              Step {index + 1} of {steps.length}
            </span>
            <span className="text-muted-foreground">{methodInfo(chosen).name}</span>
          </p>
        ) : null}
        <div>
          {step === "ready" && !doneId ? (
            <h2 className="mb-3 text-lg font-semibold" style={supportingFont}>
              Review connection
            </h2>
          ) : null}
          <div className={cn(folded.length > 0 && "border-t border-border")}>
            {folded.map((id) => (
              <DoneRow
                key={id}
                label={labelOf(id)}
                value={answerOf(c, id)}
                disabled={busy}
                onChange={() => changeFolded(id)}
              />
            ))}
          </div>
          <MotionEnter key={doneId ? "done" : step} ref={stage}>
            {doneId ? (
              <Landing
                c={c}
                machines={machines}
                environmentId={doneId}
                onAnother={reset}
                onOpenMachines={onOpenMachines}
              />
            ) : step === "ready" ? (
              <Ready
                c={c}
                note={note}
                duplicate={duplicate}
                waiting={waitingForPassword}
                onBack={back}
                onJump={jumpTo}
              />
            ) : (
              <Question
                step={step}
                c={c}
                chosen={chosen}
                error={showError}
                note={note}
                editing={index < reached}
                onPickMethod={pickMethod}
                onUsePairingLink={applyConnectionDetails}
                onNext={next}
                onBack={back}
                onTouch={() => setTried(true)}
                onTidy={tidyHost}
                onPickHost={(alias, port) => {
                  c.setField("host", alias);
                  c.setField("port", String(port ?? 22));
                  advance(steps, index, () => true);
                }}
                onAccess={(value) => {
                  c.setField("settingsAccess", value === "settings");
                  c.setField("peerManagement", value === "peer-management");
                  advance(steps, index, () => true);
                }}
              />
            )}
          </MotionEnter>
        </div>
      </div>
      {chosen && step !== "method" ? (
        <aside className="min-w-0 xl:sticky xl:top-6 xl:self-start" aria-label="Connection preview">
          <MachinePreview c={c} machines={machines} doneId={doneId} method={chosen} />
        </aside>
      ) : null}
    </div>
  );
}

/** One line of the preview: a label and the value Tabs parsed from the answers. */
function PreviewField({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <MotionEnter className="flex items-baseline justify-between gap-4 border-b border-border py-2">
      <span className="shrink-0 text-xs text-muted-foreground" style={supportingFont}>
        {label}
      </span>
      <span
        className="min-w-0 truncate text-right text-[13px]"
        style={mono ? monoFont : rowFont}
        title={value}
      >
        {value}
      </span>
    </MotionEnter>
  );
}

/** The machine as it will be saved, built from the real parsing of the answers so far. */
function MachinePreview({
  c,
  machines,
  doneId,
  method,
}: {
  c: AddMachineController;
  machines: MachinesController;
  doneId: string | null;
  method: AddMethod;
}) {
  const { form, isDesktop } = c;
  const saved = doneId ? machines.machines.find((entry) => entry.id === doneId) : undefined;
  const address = method === "link" ? describeAddress(form.address) : null;
  const ssh = method === "link" ? null : describeSsh(form, c.discovered);
  const Icon = METHOD_ICON[method];
  if (!doneId && !address && !ssh) return null;
  const title = saved?.label ?? address?.host ?? ssh?.hostname ?? "New machine";
  return (
    <div
      className="min-w-0 rounded-tile border border-border/70 bg-card/30 p-4"
      data-testid="add-preview"
      aria-label="The machine to be added"
      role="group"
    >
      <p className="text-sm font-semibold" style={supportingFont}>
        {doneId ? "Saved machine" : "Connection preview"}
      </p>
      <div className="mt-3 flex items-center gap-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-[var(--radius-tile)] bg-secondary">
          <Icon className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm" style={rowFont} title={title}>
            {title}
          </p>
          <div className="text-xs text-muted-foreground" style={supportingFont}>
            {saved ? (
              <StatusLabel state={saved.state} />
            ) : (
              `${methodInfo(method).name} · not saved yet`
            )}
          </div>
        </div>
      </div>
      <div className="mt-2 border-t border-border">
        {address ? (
          <>
            <PreviewField label="Address" value={address.host} mono />
            {address.port ? <PreviewField label="Port" value={address.port} mono /> : null}
            <PreviewField
              label="Connection"
              value={address.secure ? "Encrypted (https)" : "Plain (http)"}
            />
            {form.code.trim() ? <PreviewField label="Pairing code" value="Entered" /> : null}
            {(isDesktop && c.phase.status !== "idle") || (isDesktop && form.code.trim()) ? (
              <PreviewField label="Device access" value={accessLabel(form)} />
            ) : null}
          </>
        ) : null}
        {ssh ? (
          <>
            <PreviewField label="Host" value={ssh.hostname} mono />
            <PreviewField
              label="User"
              value={ssh.username ?? "Your ssh default"}
              mono={Boolean(ssh.username)}
            />
            {ssh.port ? <PreviewField label="Port" value={String(ssh.port)} mono /> : null}
            {ssh.fromConfig ? <PreviewField label="Found in" value="Your ssh config" /> : null}
          </>
        ) : null}
      </div>
    </div>
  );
}

function Question({
  step,
  c,
  chosen,
  error,
  note,
  editing,
  onPickMethod,
  onUsePairingLink,
  onNext,
  onBack,
  onTouch,
  onTidy,
  onPickHost,
  onAccess,
}: {
  step: Exclude<AddStepId, "ready">;
  c: AddMachineController;
  chosen: AddMethod | null;
  error: string | null;
  note: string | null;
  editing: boolean;
  onPickMethod: (method: AddMethod) => void;
  onUsePairingLink: (detection: PasteDetection) => void;
  onNext: () => void;
  onBack: () => void;
  onTouch: () => void;
  onTidy: () => void;
  onPickHost: (alias: string, port: number | null) => void;
  onAccess: (value: "standard" | "settings" | "peer-management") => void;
}) {
  const { form, isDesktop } = c;
  const onEnter = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      onNext();
    }
  };
  const fieldId = useId();
  const errorId = `${fieldId}-error`;
  const hintId = `${fieldId}-hint`;
  const addressPreview = step === "address" ? describeAddress(form.address) : null;
  const addressUsed = addressPreview?.adjusted ? addressPreview.url : null;
  const continueRow = (
    <div className="flex items-center gap-2 pt-4">
      <Button type="button" onClick={onNext}>
        {editing ? "Save" : "Continue"}
      </Button>
      <Button type="button" variant="ghost" onClick={onBack}>
        Back
      </Button>
    </div>
  );

  return (
    <section aria-label={QUESTION[step]} className={cn(step !== "method" && "pt-5")}>
      <h2 className="pb-4 text-lg font-semibold" style={supportingFont}>
        {QUESTION[step]}
      </h2>
      {step === "method" ? (
        <Hint className="max-w-xl pb-5">
          This device will see the other machine’s projects and threads. Connecting gives that
          machine no access to your local threads.
        </Hint>
      ) : null}
      {step === "method" ? (
        <div className="grid items-start gap-x-8 gap-y-6 @min-[42rem]:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
          <div className="@container/pairing min-w-0">
            <PairingLinkEntry onUse={onUsePairingLink} />
          </div>
          <section className="min-w-0" aria-labelledby={`${fieldId}-manual`}>
            <h3
              id={`${fieldId}-manual`}
              className="border-b border-border pb-2 text-sm font-semibold"
              style={supportingFont}
            >
              Set up manually
            </h3>
            {ADD_METHODS.map((m, i) => {
              const unavailable = m.desktopOnly && !isDesktop;
              return (
                <OptionRow
                  key={m.id}
                  icon={METHOD_ICON[m.id]}
                  title={m.title}
                  sub={unavailable ? "Needs the Tabs desktop app." : m.best}
                  selected={chosen === m.id}
                  disabled={unavailable}
                  autoFocus={chosen ? chosen === m.id : i === 0}
                  keyHint={String(i + 1)}
                  onPick={() => onPickMethod(m.id)}
                />
              );
            })}
          </section>
        </div>
      ) : null}

      {step === "address" ? (
        <div className="grid gap-2">
          <div className="flex items-center gap-1">
            <label className="text-sm font-medium" htmlFor={fieldId}>
              Remote address
            </label>
            <PairingHelp />
          </div>
          <Input
            id={fieldId}
            data-flow-input=""
            data-autofocus=""
            aria-describedby={error ? errorId : hintId}
            aria-invalid={error ? true : undefined}
            value={form.address}
            spellCheck={false}
            autoComplete="off"
            style={monoFont}
            placeholder="https://my-mac.tailnet.ts.net:3773"
            onChange={(event) => c.setField("address", event.target.value)}
            onBlur={() => form.address && onTouch()}
            onKeyDown={onEnter}
          />
          {error ? (
            <Hint id={errorId} tone="error" role="alert">
              {error}
            </Hint>
          ) : (
            <Hint id={hintId}>
              Copy the address shown under Pair a device on the other computer.
            </Hint>
          )}
          {!error && addressUsed ? (
            <Hint role="status">
              Tabs will use <span style={monoFont}>{addressUsed}</span>
            </Hint>
          ) : null}
          {note ? <Hint role="status">{note}</Hint> : null}
          {continueRow}
        </div>
      ) : null}

      {step === "code" ? (
        <div className="grid gap-2">
          <div className="flex items-center gap-1">
            <label className="text-sm font-medium" htmlFor={fieldId}>
              Pairing code
            </label>
            <PairingHelp />
          </div>
          <Input
            id={fieldId}
            data-flow-input=""
            data-autofocus=""
            aria-describedby={error ? errorId : hintId}
            aria-invalid={error ? true : undefined}
            type="password"
            autoComplete="off"
            value={form.code}
            style={monoFont}
            placeholder="Paste the pairing code"
            onChange={(event) => c.setField("code", event.target.value)}
            onKeyDown={onEnter}
          />
          {error ? (
            <Hint id={errorId} tone="error" role="alert">
              {error}
            </Hint>
          ) : (
            <Hint id={hintId}>
              Use the one-time code from the other computer. If it expires, make a new one there.
            </Hint>
          )}
          {continueRow}
        </div>
      ) : null}

      {step === "access" ? (
        <div role="group" aria-label={QUESTION.access} className="space-y-2">
          <Hint>
            Choose the access level that matches the pairing code from the other computer.
          </Hint>
          <OptionRow
            title="Just connect"
            sub="Access all projects and threads, run agents, edit files and use terminals."
            selected={!form.settingsAccess && !form.peerManagement}
            autoFocus
            onPick={() => onAccess("standard")}
          />
          <OptionRow
            title="Request settings access"
            sub="Use a code made with settings access on that computer."
            selected={form.settingsAccess}
            onPick={() => onAccess("settings")}
          />
          <OptionRow
            title="Request linked-environment access"
            sub="Invite, link, and unlink environments. Use a matching code and an HTTPS or loopback address."
            selected={form.peerManagement}
            onPick={() => onAccess("peer-management")}
          />
          <div className="pt-4">
            <Button type="button" variant="ghost" onClick={onBack}>
              Back
            </Button>
          </div>
        </div>
      ) : null}

      {step === "host" ? (
        <HostQuestion
          c={c}
          error={error}
          note={note}
          editing={editing}
          onEnter={onEnter}
          onTouch={onTouch}
          onTidy={onTidy}
          onNext={onNext}
          onBack={onBack}
          onPickHost={onPickHost}
        />
      ) : null}
    </section>
  );
}

function HostQuestion({
  c,
  error,
  note,
  editing,
  onEnter,
  onTouch,
  onTidy,
  onNext,
  onBack,
  onPickHost,
}: {
  c: AddMachineController;
  error: string | null;
  note: string | null;
  editing: boolean;
  onEnter: (event: KeyboardEvent<HTMLInputElement>) => void;
  onTouch: () => void;
  onTidy: () => void;
  onNext: () => void;
  onBack: () => void;
  onPickHost: (alias: string, port: number | null) => void;
}) {
  const { form } = c;
  const fieldId = useId();
  const hostInvalid = Boolean(error && validateSshTarget(form.host));
  const portInvalid = Boolean(error && !hostInvalid && validateSshPort(form.port));
  const hintId = `${fieldId}-hint`;
  const errorId = `${fieldId}-error`;
  const [filter, setFilter] = useState("");
  const query = filter.trim().toLowerCase();
  const hosts = query
    ? c.discovered.filter((h) =>
        [h.alias, h.hostname, h.username ?? ""].some((part) => part.toLowerCase().includes(query)),
      )
    : c.discovered;
  return (
    <div className="grid gap-3" style={supportingFont}>
      <p id={hintId} className="max-w-prose text-sm leading-relaxed text-muted-foreground">
        {form.method === "t3"
          ? "Use the SSH address of the machine running T3 Code. For an Ubuntu worker in WSL, use the Ubuntu address."
          : "Use the username and address you normally sign in with. An SSH alias or a pasted SSH command works too."}
      </p>
      <div className="grid grid-cols-[minmax(0,1fr)_5rem] gap-3 sm:grid-cols-[minmax(0,1fr)_6rem]">
        <div className="grid min-w-0 gap-1.5">
          <div className="flex items-center gap-1">
            <label className="text-sm font-medium" htmlFor={`${fieldId}-host`}>
              SSH address
            </label>
            <SetupHelp title="Find the SSH address">
              <ol className="list-decimal space-y-2 pl-5">
                <li>Make sure the other machine is running SSH.</li>
                <li>
                  Use the username you sign in with and the hostname or IP address of that machine.
                  You can also paste the SSH command you already use.
                </li>
              </ol>
              {form.method === "t3" ? (
                <p className="mt-3">
                  Use the address of the environment that runs T3 Code. Native Windows and Ubuntu in
                  WSL have separate thread histories.
                </p>
              ) : null}
            </SetupHelp>
          </div>
          <Input
            id={`${fieldId}-host`}
            data-flow-input=""
            data-autofocus=""
            className="min-w-0 flex-1"
            aria-describedby={hostInvalid ? `${hintId} ${errorId}` : hintId}
            aria-invalid={hostInvalid || undefined}
            value={form.host}
            spellCheck={false}
            autoComplete="off"
            style={monoFont}
            placeholder="username@computer"
            onChange={(event) => c.setField("host", event.target.value)}
            onBlur={() => {
              onTidy();
              if (form.host) onTouch();
            }}
            onKeyDown={onEnter}
          />
        </div>
        <div className="grid gap-1.5">
          <div className="flex items-center gap-1">
            <label className="text-sm font-medium" htmlFor={`${fieldId}-port`}>
              Port
            </label>
            <SetupHelp title="Which SSH port to use">
              <p>
                Use 22 unless SSH on the other computer uses a different port. If your SSH command
                includes <code>-p</code>, use the number after it.
              </p>
            </SetupHelp>
          </div>
          <Input
            id={`${fieldId}-port`}
            aria-invalid={portInvalid || undefined}
            aria-describedby={portInvalid ? errorId : undefined}
            inputMode="numeric"
            value={form.port}
            style={monoFont}
            onChange={(event) => c.setField("port", event.target.value)}
            onBlur={onTouch}
            onKeyDown={onEnter}
          />
        </div>
      </div>
      {error ? (
        <Hint id={errorId} tone="error" role="alert">
          {error}
        </Hint>
      ) : null}
      {note ? <Hint role="status">{note}</Hint> : null}
      <div className="flex items-center gap-2 pt-2">
        <Button type="button" onClick={onNext}>
          {editing ? "Save" : "Continue"}
        </Button>
        <Button type="button" variant="ghost" onClick={onBack}>
          Back
        </Button>
      </div>
      {c.discoveredLoading ? (
        <Hint className="pt-3">Looking through your ssh config…</Hint>
      ) : c.discovered.length === 0 ? (
        <Hint className="pt-3">No hosts found in ~/.ssh/config or known_hosts.</Hint>
      ) : (
        <details className="group border-t border-border pt-2">
          <summary className="flex cursor-pointer list-none items-center gap-2 py-2 text-sm font-medium text-foreground marker:content-none [&::-webkit-details-marker]:hidden">
            <ChevronDownIcon
              aria-hidden="true"
              className="size-4 -rotate-90 text-muted-foreground group-open:rotate-0"
            />
            Use a saved SSH host
          </summary>
          {c.discovered.length > 6 ? (
            <Input
              className="mb-2"
              aria-label="Filter hosts"
              placeholder={`Filter ${c.discovered.length} hosts`}
              value={filter}
              spellCheck={false}
              autoComplete="off"
              style={monoFont}
              onChange={(event) => setFilter(event.target.value)}
            />
          ) : null}
          {hosts.length === 0 ? <Hint>No saved host matches “{filter.trim()}”.</Hint> : null}
          <div
            role="group"
            aria-label="Saved SSH hosts"
            className={cn(
              "border-t border-border",
              hosts.length > 6 && "scrollbar-thin max-h-72 overflow-y-auto",
            )}
          >
            {hosts.map((h) => {
              const destination = `${h.username ? `${h.username}@` : ""}${h.hostname}${h.port ? `:${h.port}` : ""}`;
              return (
                <OptionRow
                  key={`${h.source}:${h.alias}`}
                  mono
                  title={h.alias}
                  sub={destination !== h.alias ? destination : undefined}
                  selected={form.host === h.alias}
                  onPick={() => onPickHost(h.alias, h.port)}
                />
              );
            })}
          </div>
        </details>
      )}
    </div>
  );
}

/** The last question: the real run, line by line, and the button that starts it. */
function Ready({
  c,
  note,
  duplicate,
  waiting,
  onBack,
  onJump,
}: {
  c: AddMachineController;
  note: string | null;
  duplicate: string | null;
  waiting: boolean;
  onBack: () => void;
  onJump: (id: AddStepId) => void;
}) {
  const { phase, busy } = c;
  const failed = phase.status === "error";
  return (
    <section aria-label="Ready" className="grid gap-4 pt-5">
      <div className="grid gap-2">
        <p className="text-sm text-muted-foreground" style={supportingFont}>
          Check the details above, then choose Test and add. Tabs saves the machine after the
          connection succeeds.
        </p>
        {note ? <Hint role="status">{note}</Hint> : null}
        {c.invalid && !failed ? (
          <Hint tone="warning" role="status">
            {c.invalid}
          </Hint>
        ) : null}
        {duplicate && !busy && !failed ? (
          <Hint tone="warning" role="status">
            A saved machine called {duplicate} looks like this one. Adding it again makes a second
            entry.
          </Hint>
        ) : null}
      </div>
      <RunList c={c} waiting={waiting} />
      <ProgressAndError c={c} onJump={onJump} />
      {failed ? null : (
        <div className="flex items-center gap-2">
          <Button
            type="button"
            data-autofocus=""
            disabled={busy || c.invalid !== null}
            onClick={() => void c.submit()}
          >
            {busy ? <LoaderCircleIcon className="animate-spin" /> : null}
            {busy ? "Connecting…" : "Test and add"}
          </Button>
          <Button type="button" variant="ghost" disabled={busy} onClick={onBack}>
            Back
          </Button>
        </div>
      )}
    </section>
  );
}

/** What will happen, which becomes the real progress: each line follows the stage the code is in. */
function RunList({ c, waiting }: { c: AddMachineController; waiting: boolean }) {
  const { phase, form } = c;
  const stages = stagesFor(form.method);
  const activeIndex =
    phase.status === "running" || phase.status === "error"
      ? stages.findIndex((entry) => entry.id === phase.step)
      : -1;
  const seconds = useElapsed(phase.status === "running" ? phase.startedAt : null);
  const lines = [...stages, { id: "save" as const, label: "Save the machine" }];
  return (
    <ol className="border-t border-border" aria-label="What Tabs will do" aria-live="polite">
      {lines.map((line, i) => {
        const state =
          phase.status === "idle"
            ? "pending"
            : i < activeIndex
              ? "done"
              : i === activeIndex
                ? phase.status === "error"
                  ? "failed"
                  : "active"
                : "pending";
        return (
          <li
            key={line.id}
            data-state={state}
            className="flex items-center gap-3 border-b border-border px-2 py-2.5 text-sm"
            style={rowFont}
          >
            <span className="grid size-4 shrink-0 place-items-center">
              {state === "done" ? (
                <CheckIcon className="size-3.5 text-success-foreground" />
              ) : state === "active" ? (
                <LoaderCircleIcon className="size-3.5 animate-spin text-muted-foreground motion-reduce:animate-none" />
              ) : state === "failed" ? (
                <TriangleAlertIcon className="size-3.5 text-destructive-foreground" />
              ) : (
                <CircleIcon className="size-2.5 text-muted-foreground/40" />
              )}
            </span>
            <span className={cn("min-w-0 flex-1", state === "pending" && "text-muted-foreground")}>
              {state === "active" && waiting ? "Waiting for your password" : line.label}
            </span>
            {state === "active" ? (
              <span className="text-xs text-muted-foreground" style={metaFont}>
                {waiting ? "Answer the prompt" : seconds > 0 ? `${seconds}s` : ""}
              </span>
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}

const LANDING_TONE: Record<MachineState, string> = {
  connected: "text-success-foreground",
  connecting: "text-warning-foreground",
  update: "text-warning-foreground",
  problem: "text-warning-foreground",
  offline: "text-muted-foreground",
};

/** What the saved machine looks like right now, in the app's status words. */
function Landing({
  c,
  machines,
  environmentId,
  onAnother,
  onOpenMachines,
}: {
  c: AddMachineController;
  machines: MachinesController;
  environmentId: string;
  onAnother: () => void;
  onOpenMachines?: (() => void) | undefined;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, []);
  const machine = machines.machines.find((entry) => entry.id === environmentId);
  const state = machine?.state ?? "offline";
  const connecting = state === "connecting";
  const connected = machine?.connected ?? false;
  const error = machine?.error ?? null;
  const settingsOnly = c.phase.status === "done" && c.phase.settingsAccess;
  const peerManagement = c.phase.status === "done" && c.phase.peerManagement;
  return (
    <div className="grid gap-4 pt-5" data-testid="add-landing">
      <div className="flex items-center gap-3">
        <span className="grid size-8 shrink-0 place-items-center rounded-full bg-secondary">
          <CheckIcon className="size-4 text-success-foreground" />
        </span>
        <div className="min-w-0 flex-1">
          <h3
            ref={heading}
            tabIndex={-1}
            title={machine?.label}
            className="truncate text-lg outline-none"
            style={sectionFont}
          >
            {machine?.label ?? "Machine"} is saved
          </h3>
          <Hint role="status">
            <span className={LANDING_TONE[state]}>{stateLabel(state)}</span>
            {error ? `. ${error}` : null}
          </Hint>
        </div>
      </div>
      {peerManagement ? (
        <Hint>Linked-environment access was requested. Connect again to use it.</Hint>
      ) : settingsOnly ? (
        <Hint>Settings access was requested. Connect again to use it.</Hint>
      ) : !connected && !error && !connecting ? (
        <Hint>It is saved but not connected yet. Connect to start using it.</Hint>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {!connected ? (
          <Button disabled={connecting} onClick={() => void machines.connect(environmentId)}>
            {connecting ? <LoaderCircleIcon className="animate-spin" /> : null}
            {error ? "Try again" : "Connect"}
          </Button>
        ) : null}
        <Button variant={connected ? "default" : "outline"} onClick={onAnother}>
          <PlusIcon /> Add another
        </Button>
        {onOpenMachines ? (
          <Button variant="ghost" onClick={onOpenMachines}>
            See it in Machines
          </Button>
        ) : null}
      </div>
    </div>
  );
}

/** A failure, pinned with the plain fix and a way straight back to the answer that caused it. */
function ProgressAndError({
  c,
  onJump,
}: {
  c: AddMachineController;
  onJump: (id: AddStepId) => void;
}) {
  const { phase } = c;
  if (phase.status !== "error") return null;
  const { error } = phase;
  const focus = error.focus;
  const label = focus === "method" || focus === "ready" ? "details" : LABEL[focus].toLowerCase();
  return (
    <MotionEnter
      key={error.raw}
      className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2 rounded-[16px] border bg-secondary px-4 py-4"
      role="alert"
    >
      <div className="flex items-start gap-2 wrap-anywhere text-sm font-medium">
        <TriangleAlertIcon
          aria-hidden="true"
          className="mt-0.5 size-4 shrink-0 text-destructive-foreground"
        />
        {error.title}
      </div>
      <Hint>{error.detail}</Hint>
      <p className="wrap-anywhere text-xs leading-relaxed" style={supportingFont}>
        <span className="text-muted-foreground">To fix: </span>
        {error.fix}
      </p>
      {error.raw && error.raw !== error.detail ? (
        <p className="wrap-anywhere text-[11px] text-muted-foreground/80" style={monoFont}>
          {error.raw}
        </p>
      ) : null}
      <div className="mt-1 flex flex-wrap gap-2">
        <Button size="sm" onClick={() => void c.submit()}>
          Try again
        </Button>
        <Button size="sm" variant="ghost" onClick={() => onJump(focus)}>
          Change {label}
        </Button>
      </div>
    </MotionEnter>
  );
}

function useElapsed(startedAt: number | null) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (startedAt === null) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [startedAt]);
  return startedAt === null ? 0 : Math.max(0, Math.floor((now - startedAt) / 1000));
}

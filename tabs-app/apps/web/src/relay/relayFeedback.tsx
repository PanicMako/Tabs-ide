/** Toasts for Relay actions: what was saved, with Undo, and a few times to move a reminder to. */
import { formatRelayDue, parseRelayCommand } from "@tabs/shared/relayCommand";
import { useState, type ReactNode } from "react";
import type { NativeApi, ProjectId, RelayItem, ThreadId } from "@tabs/contracts";

import { toastManager } from "~/components/ui/toast";
import {
  delegateRelayText,
  relayTimeChoices,
  runRelayQuickIntent,
  type RelayContext,
  type RelayQuickOutcome,
  type RelayTimeChoice,
} from "./relayCommands";

const KIND_LABEL: Record<RelayItem["kind"], string> = {
  todo: "To-do",
  reminder: "Reminder",
  context: "Context",
  note: "Note",
};

const CHIP_CLASS =
  "rounded-(--radius-control) px-1.5 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground";

const errorText = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

/** A row of small text buttons shown under a toast's description. */
export function RelayToastChoices(props: {
  readonly lead?: string;
  readonly choices: ReadonlyArray<{ label: string; run: () => void }>;
}) {
  return (
    <span className="mt-1 flex flex-wrap items-center gap-x-0.5 gap-y-1">
      {props.lead ? <span className="pe-1 text-xs">{props.lead}</span> : null}
      {props.choices.map((choice) => (
        <button key={choice.label} type="button" className={CHIP_CLASS} onClick={choice.run}>
          {choice.label}
        </button>
      ))}
    </span>
  );
}

/** Opens as a quiet "Change time" link, then swaps to the few times on offer. */
function ChangeTime(props: {
  readonly detail: string;
  readonly onPick: (choice: RelayTimeChoice) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <span className="flex flex-col">
      <span>{props.detail}</span>
      {open ? (
        <RelayToastChoices
          choices={relayTimeChoices().map((choice) => ({
            label: choice.label,
            run: () => props.onPick(choice),
          }))}
        />
      ) : (
        <RelayToastChoices choices={[{ label: "Change time", run: () => setOpen(true) }]} />
      )}
    </span>
  );
}

function toastError(title: string, cause: unknown) {
  toastManager.add({ type: "error", title, description: errorText(cause) });
}

export interface RelayPresentOptions {
  readonly destinationLabel?: string | undefined;
  /** Shows an "Open in Relay" action on saved items; leave out when Relay is not available. */
  readonly openRelay?: (() => void) | undefined;
}

/** Tells the person what a quick `@relay` message did. */
export function presentRelayOutcome(
  outcome: RelayQuickOutcome,
  options: RelayPresentOptions = {},
): void {
  if (outcome.type === "no-match") {
    toastManager.add({
      type: "warning",
      title: "Nothing to tick off",
      description: `No open to-do or reminder matches “${outcome.query}”.`,
    });
    return;
  }
  const undo = {
    children: "Undo",
    onClick: () => {
      outcome.undo().then(
        () => toastManager.add({ type: "info", title: "Undone" }),
        (cause) => toastError("Could not undo", cause),
      );
    },
  };
  if (outcome.type === "completed") {
    toastManager.add({
      type: "success",
      title: "Marked done",
      description:
        options.destinationLabel && outcome.item.projectId !== null
          ? `${outcome.item.title} · ${options.destinationLabel}`
          : outcome.item.title,
      timeout: 8_000,
      actionProps: undo,
    });
    return;
  }
  const { item } = outcome;
  const detail = [
    item.title,
    options.destinationLabel,
    item.dueAt !== null ? formatRelayDue(Date.parse(item.dueAt)) : undefined,
  ]
    .filter(Boolean)
    .join(" · ");
  let toastId: ReturnType<typeof toastManager.add> | null = null;
  const description: ReactNode =
    outcome.guessedTime && item.kind === "reminder" ? (
      <ChangeTime
        detail={detail}
        onPick={(choice) => {
          if (toastId !== null) toastManager.close(toastId);
          outcome.reschedule(choice.due).then(
            (updated) =>
              toastManager.add({
                type: "success",
                title: "Reminder moved",
                description: `${updated.title} · ${formatRelayDue(choice.due)}`,
              }),
            (cause) => toastError("Could not change the time", cause),
          );
        }}
      />
    ) : (
      detail
    );
  const { openRelay } = options;
  const withOpen: ReactNode = openRelay ? (
    <span className="flex flex-col">
      {description}
      <RelayToastChoices
        choices={[
          {
            label: "Open in Relay",
            run: () => {
              if (toastId !== null) toastManager.close(toastId);
              openRelay();
            },
          },
        ]}
      />
    </span>
  ) : (
    description
  );
  toastId = toastManager.add({
    type: "success",
    title: `${KIND_LABEL[item.kind]} saved`,
    description: withOpen,
    timeout: 8_000,
    data: { interactive: true },
    actionProps: undo,
  });
}

/** Runs a quick outcome's promise and presents it, with an error toast on failure. */
export async function presentRelayRun(
  run: Promise<RelayQuickOutcome>,
  options: RelayPresentOptions = {},
): Promise<boolean> {
  try {
    presentRelayOutcome(await run, options);
    return true;
  } catch (cause) {
    toastError("Could not reach Relay", cause);
    return false;
  }
}

/**
 * One `@relay` message from outside the composer (Quick Actions): quick intents are saved and
 * toasted here, anything for an agent goes to `startAgent` with the text as typed. Resolves
 * once the message has been handled.
 */
export async function submitRelayMessage(
  text: string,
  context: RelayContext,
  startAgent: (text: string) => Promise<void>,
  options: RelayPresentOptions = {},
): Promise<void> {
  const intent = parseRelayCommand(text, context.now);
  if (intent.type === "empty") return;
  if (intent.type === "agent") {
    await startAgent(text);
    return;
  }
  if (!(await presentRelayRun(runRelayQuickIntent(intent, context), options))) {
    throw new Error("Relay could not save that. Try again.");
  }
}

/** Starts the agent for an `@relay` message and toasts "Relay is on it" with a way to open it. */
export async function delegateRelayAgent(
  api: Pick<NativeApi["relayNotebook"], "delegate">,
  projectId: ProjectId,
  text: string,
  openThread: (threadId: ThreadId) => void,
): Promise<void> {
  const threadId = await delegateRelayText(api, projectId, text);
  toastManager.add({
    type: "success",
    title: "Relay is on it",
    timeout: 8_000,
    actionProps: { children: "Open", onClick: () => openThread(threadId) },
  });
}

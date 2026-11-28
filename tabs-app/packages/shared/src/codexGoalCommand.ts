export type CodexGoalCommand =
  | { readonly type: "show" }
  | { readonly type: "clear" }
  | { readonly type: "pause" }
  | { readonly type: "resume" }
  | { readonly type: "set"; readonly objective: string };

/**
 * Parses a `/goal` message the way the Codex TUI does: `clear`, `pause` and
 * `resume` control the current goal, a bare `/goal` shows it, and any other
 * text becomes the new objective. Returns null for every other message.
 */
export function parseCodexGoalCommand(text: string): CodexGoalCommand | null {
  const match = /^\/goal(?:\s+([\s\S]*))?$/u.exec(text.trim());
  if (match === null) return null;
  const argument = (match[1] ?? "").trim();
  switch (argument.toLowerCase()) {
    case "":
    case "edit":
      return { type: "show" };
    case "clear":
      return { type: "clear" };
    case "pause":
      return { type: "pause" };
    case "resume":
      return { type: "resume" };
    default:
      return { type: "set", objective: argument };
  }
}

/** Attachments turn a command-shaped message into an ordinary prompt. */
export function parseUnattachedCodexGoal(message: {
  readonly text: string;
  readonly attachments: ReadonlyArray<unknown>;
}): CodexGoalCommand | null {
  return message.attachments.length === 0 ? parseCodexGoalCommand(message.text) : null;
}

export function claudeGoalControlError(command: CodexGoalCommand | null): string | undefined {
  if (command?.type === "pause" || command?.type === "resume") {
    return "Claude goals cannot be paused or resumed. Send /goal clear to remove the goal.";
  }
}

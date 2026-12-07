const PLAN_INSTRUCTION =
  "Start by reviewing these criteria and proposing a plan for approval. After approval, implement the plan and report how each criterion was verified, with the relevant files, checks, and any remaining uncertainty.";

export interface IssueIntake {
  readonly url: string;
  readonly title: string;
  readonly criteria: string;
}

function httpsIssueUrl(value: string): string {
  const url = new URL(value.trim());
  if (url.protocol !== "https:" || url.username || url.password) {
    throw new Error("Use an HTTPS issue link without embedded credentials.");
  }
  return url.href;
}

export function issueIntakePrompt(input: IssueIntake): string {
  return [
    `Issue: ${input.title.trim().replace(/\s+/g, " ")}`,
    `Source: ${httpsIssueUrl(input.url)}`,
    "",
    "Acceptance criteria",
    input.criteria.trim(),
    "",
    PLAN_INSTRUCTION,
  ].join("\n");
}

/** Restore task context from the committed user message on any connected client. */
export function readIssueIntakePrompt(text: string): IssueIntake | null {
  const match = /(?:^|\n)Issue: ([^\n]+)\nSource: ([^\n]+)\n\nAcceptance criteria\n/.exec(text);
  if (!match?.[1] || !match[2]) return null;
  const start = match.index + match[0].length;
  const end = text.indexOf(`\n\n${PLAN_INSTRUCTION}`, start);
  if (end < 0) return null;
  const criteria = text.slice(start, end).trim();
  if (!criteria) return null;
  try {
    return { title: match[1], url: httpsIssueUrl(match[2]), criteria };
  } catch {
    return null;
  }
}

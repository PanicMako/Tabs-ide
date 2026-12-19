import {
  actionableControl,
  headerTitle,
  matchControls,
  normalize,
  readControl,
  validControl,
  type ControlMatch,
} from "./controlMatch.ts";
import { DEFAULT_QUERY_MAX_ELEMENTS, treePage } from "./treePage.ts";
import { hasIncompleteTree, parseComputerTreeText } from "./treeText.ts";

export { DEFAULT_QUERY_MAX_ELEMENTS };

export interface WaitCondition {
  /** Require the same matching evidence on two consecutive reads. */
  readonly stable?: boolean | undefined;
  /** Text in a visible label or value, case insensitive. */
  readonly text?: string | undefined;
  /** Prefer the exact command name. A disabled Save must not match Save As. */
  readonly enabled?: string | undefined;
  /** The actual title, excluding the window frame and coordinate guidance. */
  readonly windowTitle?: string | undefined;
  /** Only a complete accessibility observation can establish absence. */
  readonly absent?: string | undefined;
  readonly control?: ControlMatch | undefined;
}

/** Search keeps ancestors and stable full-window indexes. */
export function filterTreeByQuery(
  treeText: string,
  query: string,
  maxElements = DEFAULT_QUERY_MAX_ELEMENTS,
) {
  if (!query.trim()) return null;
  const page = treePage(treeText, { query, maxMatches: maxElements });
  return page.matchCount ? { text: page.text, matches: page.matchCount } : null;
}

interface WindowEvidence {
  readonly title?: string | undefined;
  readonly truncated?: boolean | undefined;
}

/** Match native data, never index numbers, state annotations, or text from the tool itself. */
export function evaluateWaitCondition(
  treeText: string,
  condition: WaitCondition,
  window?: WindowEvidence,
) {
  const result = checkWaitCondition(treeText, condition, window);
  return result === "incomplete" ? null : result;
}

/** A wait can continue on insufficient evidence. A mutation must stop instead. */
export function checkWaitCondition(
  treeText: string,
  condition: WaitCondition,
  window?: WindowEvidence,
) {
  if (!hasWaitCondition(condition)) return null;
  const { header, elements, footer } = parseComputerTreeText(treeText);
  if (condition.windowTitle) {
    const title = window?.title !== undefined ? normalize(window.title) : headerTitle(header);
    if (!title.includes(normalize(condition.windowTitle))) return null;
  }
  const indexes = new Set<number>();
  const partial = !elements.length || window?.truncated || hasIncompleteTree(footer);
  if (condition.control) {
    const matches = matchControls(elements, condition.control);
    if (!matches.indexes.size)
      return matches.incomplete || partial ? ("incomplete" as const) : null;
    for (const index of matches.indexes) indexes.add(index);
  }
  const text = condition.text && normalize(condition.text);
  const enabled = condition.enabled && normalize(condition.enabled);
  const absent = condition.absent && normalize(condition.absent);
  if (text || enabled || absent) {
    let foundText = !text;
    let exactCommands: number[] | undefined;
    const otherCommands: number[] = [];
    let incompleteText = partial;
    let incompleteEnabled = partial;
    for (const element of elements) {
      const control = readControl(element);
      const contains = (needle: string) =>
        control.label.includes(needle) || control.value.includes(needle);
      if (absent && contains(absent)) return null;
      if (control.labelClipped || control.valueClipped) incompleteText = true;
      if (text && contains(text)) {
        foundText = true;
        indexes.add(element.index);
      }
      if (enabled && actionableControl(control)) {
        if (!control.labelClipped && control.label === enabled) {
          // Record the exact command even if all its instances are disabled.
          exactCommands ??= [];
          if (!control.states.has("disabled")) exactCommands.push(element.index);
        } else if (!control.states.has("disabled")) {
          if (control.labelClipped) incompleteEnabled = true;
          if (control.label.includes(enabled)) otherCommands.push(element.index);
        }
      }
    }
    // A missing branch could contain the exact command. Only a complete
    // observation can fall back to a substring in a different command.
    const commands = exactCommands ?? (partial ? [] : otherCommands);
    const foundEnabled = !enabled || commands.length > 0;
    if (exactCommands) incompleteEnabled = partial;
    if ((!foundText && !incompleteText) || (!foundEnabled && !incompleteEnabled)) return null;
    if (!foundText || !foundEnabled || (absent && incompleteText)) return "incomplete" as const;
    for (const index of commands) indexes.add(index);
  }
  const matches = elements
    .filter(({ index }) => indexes.has(index))
    .map(({ lines }) => lines.join("\n"));
  return { matches, indexes };
}

export function hasWaitCondition(condition: WaitCondition): boolean {
  const fields = [condition.text, condition.enabled, condition.windowTitle, condition.absent];
  if (fields.some((field) => field !== undefined && !field.trim())) return false;
  if (condition.control && !validControl(condition.control)) return false;
  return !!condition.control || fields.some((value) => value !== undefined);
}

/** True when a diff reports nothing changed after an action. */
export function treeUnchanged(treeText: string): boolean {
  return treeText
    .split("\n")
    .includes("No change in the accessibility tree since the previous snapshot.");
}

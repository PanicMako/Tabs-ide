import type { ComputerTreeElement } from "./treeText.ts";

export interface ControlMatch {
  readonly role?: string | undefined;
  readonly label?: string | undefined;
  readonly value?: string | undefined;
  readonly within?: string | undefined;
  readonly state?:
    | "enabled"
    | "disabled"
    | "focused"
    | "selected"
    | "checked"
    | "unchecked"
    | "mixed"
    | "expanded"
    | "collapsed"
    | undefined;
}

export const normalize = (text: string) => text.normalize("NFC").trim().toLowerCase();

function roleKey(text: string) {
  // AT-SPI calls an ordinary button a "push button". Preserve specialized
  // roles and macOS subroles so a radio or toggle is never a button match.
  return normalize(text)
    .replace(/\s+/gu, "")
    .split("/")
    .map((part) => part.replace(/^ax/u, "").replace(/^pushbutton$/u, "button"))
    .join("/");
}

export function validControl(match: ControlMatch) {
  const fields = [match.role, match.label, match.value, match.within];
  return (
    (match.role !== undefined || match.label !== undefined) &&
    (match.role === undefined || roleKey(match.role).split("/").every(Boolean)) &&
    fields.every((field) => field === undefined || !!field.trim())
  );
}

// Native renderers JSON-quote the label and value. Quoted text is untrusted and can itself
// contain fake state markers, escaped quotes, or a string such as 'value="completed"'.
const QUOTED = /"(?:[^"\\]|\\.)*"/gu;
function decode(raw: string) {
  try {
    const value: unknown = JSON.parse(raw);
    return typeof value === "string" ? value : "";
  } catch {
    return "";
  }
}

export function headerTitle(header: readonly string[]) {
  const title = header.find((line) => line.startsWith("Window: "))?.match(QUOTED)?.[0];
  return title ? normalize(decode(title)) : "";
}

export function readControl(element: ComputerTreeElement) {
  const line = element.lines[0] ?? "";
  const role = roleKey(/^\t*\d+ (\S+)/u.exec(line)?.[1] ?? "");
  let label = "";
  let value = "";
  let labelClipped = false;
  let valueClipped = false;
  const flags = line.replace(QUOTED, (quoted: string, offset: number) => {
    const raw = decode(quoted);
    // All three native renderers clip at 100 characters or more. Check before
    // trimming and Unicode normalization, both of which can shorten a value.
    const clipped = raw.length >= 103 && raw.endsWith("...");
    const visible = normalize(clipped ? raw.slice(0, -3) : raw);
    if (line.slice(0, offset).endsWith("value=")) {
      value = visible;
      valueClipped = clipped;
    } else {
      label = visible;
      labelClipped = clipped;
    }
    return "";
  });
  const states = new Set(Array.from(flags.matchAll(/\(([a-z]+)\)/gu), (match) => match[1]));
  if (states.has("secure")) {
    value = "";
    valueClipped = false;
  } else if (flags.includes("(value truncated)")) {
    valueClipped = true;
  }
  return { role, label, value, states, labelClipped, valueClipped };
}

type Control = ReturnType<typeof readControl>;
export function actionableControl({ role, states }: Control) {
  return (
    role !== "" &&
    !states.has("secure") &&
    !/^(?:statictext|static|text|label|heading|window|frame|group|pane|panel|statusbar|toolbar|document|unknown|image|separator)(?:\/|$)/u.test(
      role,
    )
  );
}

function enabledControl(control: Control) {
  if (control.states.has("disabled") || control.states.has("secure")) return false;
  // AT-SPI exposes editors as text. Windows also uses Text for static labels.
  return actionableControl(control) || (control.role === "text" && control.states.has("editable"));
}

export function matchingControlIndexes(
  elements: readonly ComputerTreeElement[],
  match: ControlMatch,
) {
  return matchControls(elements, match).indexes;
}

function exactText(visible: string, clipped: boolean, wanted: string) {
  if (!clipped) return visible === wanted;
  // A clipped prefix can rule a control out, but it cannot confirm equality.
  return wanted.startsWith(visible) ? "incomplete" : false;
}

/** Distinguish "no such control" from an otherwise eligible control with a partial name. */
export function matchControls(elements: readonly ComputerTreeElement[], match: ControlMatch) {
  const result = { indexes: new Set<number>(), incomplete: false };
  if (!validControl(match)) return result;
  const role = match.role && roleKey(match.role);
  const label = match.label && normalize(match.label);
  const value = match.value && normalize(match.value);
  const within = match.within && normalize(match.within);
  const ancestors: { depth: number; control: Control }[] = [];
  for (const element of elements) {
    const current = readControl(element);
    while (ancestors.length && ancestors.at(-1)!.depth >= element.depth) ancestors.pop();
    if (
      (!role || role === current.role || role === current.role.split("/")[0]) &&
      (!match.state ||
        (match.state === "enabled" ? enabledControl(current) : current.states.has(match.state)))
    ) {
      const name = !label || exactText(current.label, current.labelClipped, label);
      const content = !value || exactText(current.value, current.valueClipped, value);
      const parents = within
        ? ancestors.map(({ control }) => exactText(control.label, control.labelClipped, within))
        : [];
      const inside = !within || parents.includes(true);
      if (name === true && content === true && inside) result.indexes.add(element.index);
      else if (name && content && (inside || parents.includes("incomplete")))
        result.incomplete = true;
    }
    ancestors.push({ depth: element.depth, control: current });
  }
  return result;
}

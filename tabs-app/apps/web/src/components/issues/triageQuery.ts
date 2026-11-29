import type { IssueListState } from "@tabs/contracts";

/** Filters the Triage command bar understands, in the shape the issue workspace keeps them. */
export interface TriageFilters {
  readonly status: IssueListState;
  readonly labels: readonly string[];
  readonly assignee: string | undefined;
  readonly sort: "updated" | "created";
  /** Free text left over once every filter token is taken out. */
  readonly query: string;
}

export interface ParsedTriageQuery extends TriageFilters {
  /** Filter words that were not complete yet (`is:clo`, `label:`). They apply nothing. */
  readonly ignored: readonly string[];
}

export const DEFAULT_TRIAGE_STATUS: IssueListState = "open";
export const DEFAULT_TRIAGE_SORT: TriageFilters["sort"] = "updated";

const TOKEN = /^(is|label|assignee|sort):/i;
const STATUS_VALUES: readonly IssueListState[] = ["open", "closed", "all"];

interface Word {
  /** The text exactly as typed. */
  readonly raw: string;
  readonly key?: "is" | "label" | "assignee" | "sort";
  readonly value?: string;
}

/** Splits the bar into words. Quotes keep a value or a phrase together. */
function words(input: string): Word[] {
  const result: Word[] = [];
  let index = 0;
  while (index < input.length) {
    if (/\s/.test(input[index]!)) {
      index += 1;
      continue;
    }
    const start = index;
    const token = TOKEN.exec(input.slice(index));
    if (token) {
      const key = token[1]!.toLowerCase() as NonNullable<Word["key"]>;
      index += token[0].length;
      let value: string;
      if (input[index] === '"') {
        const close = input.indexOf('"', index + 1);
        value = input.slice(index + 1, close === -1 ? input.length : close);
        index = close === -1 ? input.length : close + 1;
        // Anything glued to the closing quote belongs to the same word.
        while (index < input.length && !/\s/.test(input[index]!)) index += 1;
      } else {
        const from = index;
        while (index < input.length && !/\s/.test(input[index]!)) index += 1;
        value = input.slice(from, index);
      }
      result.push({ raw: input.slice(start, index), key, value });
      continue;
    }
    let quoted = false;
    while (index < input.length && (quoted || !/\s/.test(input[index]!))) {
      if (input[index] === '"') quoted = !quoted;
      index += 1;
    }
    result.push({ raw: input.slice(start, index) });
  }
  return result;
}

/**
 * Reads the command bar. `is:open|closed|all`, `label:x` (repeatable, `label:"two words"`),
 * `assignee:x` and `sort:new|updated` become filters; everything else is the search text. For a
 * single-valued filter the last one wins. Incomplete filter words are skipped rather than
 * searched for, so half-typed `is:clo` never flashes an empty result.
 */
export function parseTriageQuery(input: string): ParsedTriageQuery {
  let status: IssueListState = DEFAULT_TRIAGE_STATUS;
  let sort: TriageFilters["sort"] = DEFAULT_TRIAGE_SORT;
  let assignee: string | undefined;
  const labels: string[] = [];
  const text: string[] = [];
  const ignored: string[] = [];
  for (const word of words(input)) {
    if (!word.key) {
      text.push(word.raw);
      continue;
    }
    const value = word.value?.trim() ?? "";
    const lower = value.toLowerCase();
    if (word.key === "is" && (STATUS_VALUES as readonly string[]).includes(lower)) {
      status = lower as IssueListState;
    } else if (word.key === "sort" && (lower === "new" || lower === "updated")) {
      sort = lower === "new" ? "created" : "updated";
    } else if (word.key === "label" && value) {
      if (!labels.includes(value)) labels.push(value);
    } else if (word.key === "assignee" && value) {
      assignee = value;
    } else {
      ignored.push(word.raw);
    }
  }
  return { status, labels, assignee, sort, query: text.join(" "), ignored };
}

function quoteValue(value: string): string {
  const clean = value.replaceAll('"', "");
  return /\s/.test(clean) ? `"${clean}"` : clean;
}

/**
 * Writes filters back as bar text, in a fixed order (status, labels, assignee, sort, then the
 * free text). Defaults are left out, so `is:open` never appears on its own.
 */
export function serializeTriageQuery(filters: TriageFilters): string {
  const parts: string[] = [];
  if (filters.status !== DEFAULT_TRIAGE_STATUS) parts.push(`is:${filters.status}`);
  for (const label of filters.labels) {
    if (label.replaceAll('"', "").trim()) parts.push(`label:${quoteValue(label)}`);
  }
  if (filters.assignee?.replaceAll('"', "").trim()) {
    parts.push(`assignee:${quoteValue(filters.assignee)}`);
  }
  if (filters.sort !== DEFAULT_TRIAGE_SORT) parts.push("sort:new");
  const query = filters.query.trim();
  if (query) parts.push(query);
  return parts.join(" ");
}

/** One active filter, written the way it is typed, for the removable list under the bar. */
export interface TriageFilterToken {
  readonly id: string;
  readonly text: string;
  readonly without: TriageFilters;
}

export function triageFilterTokens(filters: TriageFilters): TriageFilterToken[] {
  const tokens: TriageFilterToken[] = [];
  if (filters.status !== DEFAULT_TRIAGE_STATUS) {
    tokens.push({
      id: "status",
      text: `is:${filters.status}`,
      without: { ...filters, status: DEFAULT_TRIAGE_STATUS },
    });
  }
  for (const label of filters.labels) {
    tokens.push({
      id: `label:${label}`,
      text: `label:${quoteValue(label)}`,
      without: { ...filters, labels: filters.labels.filter((item) => item !== label) },
    });
  }
  if (filters.assignee) {
    tokens.push({
      id: "assignee",
      text: `assignee:${quoteValue(filters.assignee)}`,
      without: { ...filters, assignee: undefined },
    });
  }
  if (filters.sort !== DEFAULT_TRIAGE_SORT) {
    tokens.push({
      id: "sort",
      text: "sort:new",
      without: { ...filters, sort: DEFAULT_TRIAGE_SORT },
    });
  }
  return tokens;
}

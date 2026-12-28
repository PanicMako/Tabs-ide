import type { ThreadId } from "@tabs/contracts";
import * as Schema from "effect/Schema";

export const GroupPreferences = Schema.Struct({
  members: Schema.Record(Schema.String, Schema.String),
  closed: Schema.Array(Schema.String),
});
export const emptyGroups: typeof GroupPreferences.Type = { members: {}, closed: [] };

export function assignGroup(
  previous: typeof GroupPreferences.Type,
  ids: readonly string[],
  name: string,
) {
  const members = new Map(Object.entries(previous.members));
  for (const id of ids) {
    if (name) members.set(id, name);
    else members.delete(id);
  }
  const names = new Set(members.values());
  return {
    members: Object.fromEntries(members),
    closed: previous.closed.filter((key) => key !== name && names.has(key)),
  };
}

export function groupForThread(groups: typeof GroupPreferences.Type, id: string) {
  return Object.hasOwn(groups.members, id) ? groups.members[id] : undefined;
}

export interface Selection {
  readonly scope: string;
  readonly ids: readonly ThreadId[];
  readonly anchor: ThreadId | null;
}
export function selectRows(
  previous: Selection | null,
  scope: string,
  order: readonly ThreadId[],
  target: ThreadId,
  active: ThreadId | null,
  range: boolean,
): Selection {
  const current = previous?.scope === scope ? previous : null;
  const anchor = current?.anchor ?? active;
  const start = anchor === null ? -1 : order.indexOf(anchor);
  const end = order.indexOf(target);
  const ids = new Set(current?.ids ?? []);
  if (range && start !== -1 && end !== -1) {
    for (const id of order.slice(Math.min(start, end), Math.max(start, end) + 1)) ids.add(id);
  } else {
    if (!current && active && active !== target && order.includes(active)) ids.add(active);
    if (!ids.delete(target)) ids.add(target);
  }
  return {
    scope,
    ids: order.filter((id) => ids.has(id)),
    anchor: range && start >= 0 ? anchor : target,
  };
}

export type GroupHeading = { kind: "group"; name: string; section: string; ids: ThreadId[] };

// Move whole families together. Group membership never changes the underlying thread tree.
export function organizeRows<
  T extends
    | { kind: "thread" | "summary"; section: string; depth: number; thread: { id: ThreadId } }
    | { kind: "disclosure"; section: string },
>(
  rows: readonly T[],
  groups: typeof GroupPreferences.Type,
  active: ThreadId | null,
): readonly (T | GroupHeading)[] {
  if (!Object.keys(groups.members).length) return rows;
  const output: (T | GroupHeading)[] = [];
  const blocks = new Map<GroupHeading, T[]>();
  const headings = new Map<string, GroupHeading>();
  let heading: GroupHeading | undefined;
  for (const row of rows) {
    if (row.kind === "disclosure") {
      heading = undefined;
      output.push(row);
      continue;
    }
    if (row.kind === "thread" && row.depth === 0) {
      const name = groupForThread(groups, row.thread.id);
      heading = undefined;
      if (name) {
        const key = JSON.stringify([row.section, name]);
        heading = headings.get(key);
        if (!heading) {
          heading = { kind: "group", name, section: row.section, ids: [] };
          headings.set(key, heading);
          blocks.set(heading, []);
          output.push(heading);
        }
        heading.ids.push(row.thread.id);
      }
    }
    if (heading) blocks.get(heading)!.push(row);
    else output.push(row);
  }
  const closed = new Set(groups.closed);
  return output.flatMap<T | GroupHeading>((item) => {
    if (item.kind !== "group") return [item];
    const children = blocks.get(item)!;
    return [
      item,
      ...(closed.has(item.name)
        ? children.filter((row) => row.kind === "thread" && row.thread.id === active)
        : children),
    ];
  });
}

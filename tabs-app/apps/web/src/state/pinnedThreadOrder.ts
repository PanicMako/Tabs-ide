const DIGITS = "abcdefghijklmnopqrstuvwxyz";
/** Prefix of a tier that sorts before every plain key (see `activeThreadSortKey`). */
export const LEADING_ORDER_TIER = "0";
const IMPLIED_KEY_WIDTH = 10;
const IMPLIED_KEY_MAX_MS = DIGITS.length ** IMPLIED_KEY_WIDTH - 1;

function valid(key: string): boolean {
  if (key.startsWith(LEADING_ORDER_TIER)) key = key.slice(LEADING_ORDER_TIER.length);
  return key.length > 0 && [...key].every((char) => DIGITS.includes(char)) && key.at(-1) !== "a";
}

function midpoint(before: string, after: string): string {
  if (after !== "" && before >= after) throw new Error("pin order bounds are out of order");
  if (after !== "") {
    let shared = 0;
    while ((before.charAt(shared) || "a") === after.charAt(shared)) shared += 1;
    if (shared > 0)
      return after.slice(0, shared) + midpoint(before.slice(shared), after.slice(shared));
  }
  const low = before === "" ? 0 : DIGITS.indexOf(before.charAt(0));
  const high = after === "" ? DIGITS.length : DIGITS.indexOf(after.charAt(0));
  if (high - low > 1) return DIGITS.charAt(Math.round((low + high) / 2));
  if (after.length > 1) return after.charAt(0);
  return DIGITS.charAt(low) + midpoint(before.slice(1), "");
}

export function pinOrderKeyBetween(before: string | null, after: string | null): string | null {
  const a = before ?? "";
  const b = after ?? "";
  if (a !== "" && !valid(a)) return null;
  if (b !== "" && !valid(b)) return null;
  if (b !== "" && a >= b) return null;
  if (b.startsWith(LEADING_ORDER_TIER)) {
    return (
      LEADING_ORDER_TIER +
      midpoint(a.slice(LEADING_ORDER_TIER.length), b.slice(LEADING_ORDER_TIER.length))
    );
  }
  if (a.startsWith(LEADING_ORDER_TIER)) {
    return LEADING_ORDER_TIER + midpoint(a.slice(LEADING_ORDER_TIER.length), "");
  }
  return midpoint(a, b);
}

function spreadKeys(count: number): string[] {
  let width = 2;
  let space = DIGITS.length ** width;
  while (space <= (count + 1) * 2) {
    width += 1;
    space *= DIGITS.length;
  }
  const step = space / (count + 1);
  let previous = 0;
  return Array.from({ length: count }, (_, index) => {
    let value = Math.max(Math.round(step * (index + 1)), previous + 1);
    if (value % DIGITS.length === 0) value += 1;
    value = Math.min(value, space - 1);
    previous = value;
    let remaining = value;
    let key = "";
    for (let digit = 0; digit < width; digit += 1) {
      key = DIGITS.charAt(remaining % DIGITS.length) + key;
      remaining = Math.floor(remaining / DIGITS.length);
    }
    return key;
  });
}

function toSortableTimestamp(iso: string | null | undefined): number {
  if (!iso) return 0;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

export type ActiveOrderThread = {
  readonly id: string;
  readonly environmentId?: string | undefined;
  readonly createdAt: string;
  readonly unsettledAt?: string | null | undefined;
  readonly activeOrderKey?: string | null | undefined;
};

/** Descending base-26 key in the leading tier so new and reopened threads sort ahead of arranged ones. */
export function activeOrderKeyAt(timestamp: number): string {
  let value = IMPLIED_KEY_MAX_MS - Math.min(Math.max(Math.trunc(timestamp), 0), IMPLIED_KEY_MAX_MS);
  const chars = Array.from<number>({ length: IMPLIED_KEY_WIDTH });
  for (let index = IMPLIED_KEY_WIDTH - 1; index >= 0; index -= 1) {
    chars[index] = 97 + (value % DIGITS.length);
    value = Math.floor(value / DIGITS.length);
  }
  // Trailing "n" leaves room to place a thread directly above or below this one.
  return `${LEADING_ORDER_TIER}${String.fromCharCode(...chars)}n`;
}

export function activeThreadSortKey(thread: ActiveOrderThread): string {
  if (thread.activeOrderKey != null) return thread.activeOrderKey;
  return activeOrderKeyAt(
    Math.max(toSortableTimestamp(thread.createdAt), toSortableTimestamp(thread.unsettledAt)),
  );
}

export function sortActiveThreadsByOrderKey<T extends ActiveOrderThread>(
  threads: readonly T[],
): T[] {
  if (threads.length < 2) return [...threads];
  const keys = new Map(threads.map((thread) => [thread, activeThreadSortKey(thread)]));
  return [...threads].sort((left, right) => {
    const leftKey = keys.get(left)!;
    const rightKey = keys.get(right)!;
    return (
      (leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0) ||
      left.id.localeCompare(right.id) ||
      (left.environmentId ?? "").localeCompare(right.environmentId ?? "")
    );
  });
}

function planOrderKeyReorder(input: {
  readonly orderedIds: readonly string[];
  readonly keysById: ReadonlyMap<string, string | null | undefined>;
  readonly movedId: string;
  readonly topKey?: string | null | undefined;
}): ReadonlyArray<{ readonly id: string; readonly orderKey: string }> {
  const { orderedIds, keysById, movedId, topKey } = input;
  const index = orderedIds.indexOf(movedId);
  if (index < 0) return [];
  const visibleIds = new Set(orderedIds);
  const reservedKeys = new Set<string>();
  for (const [id, key] of keysById) {
    if (!visibleIds.has(id) && key != null) reservedKeys.add(key);
  }
  const beforeId = index > 0 ? orderedIds[index - 1]! : null;
  const afterId = index < orderedIds.length - 1 ? orderedIds[index + 1]! : null;
  const before = beforeId === null ? null : (keysById.get(beforeId) ?? null);
  const after = afterId === null ? null : (keysById.get(afterId) ?? null);
  if ((beforeId === null || before !== null) && (afterId === null || after !== null)) {
    const lower = before === null && topKey && (after === null || topKey < after) ? topKey : before;
    let key = pinOrderKeyBetween(lower, after);
    while (key !== null && reservedKeys.has(key)) key = pinOrderKeyBetween(key, after);
    if (key !== null) return [{ id: movedId, orderKey: key }];
  }
  const keys = spreadKeys(orderedIds.length + reservedKeys.size)
    .filter((key) => !reservedKeys.has(key))
    .slice(0, orderedIds.length);
  return orderedIds.flatMap((id, keyIndex) =>
    keysById.get(id) === keys[keyIndex] ? [] : [{ id, orderKey: keys[keyIndex]! }],
  );
}

export function planPinnedReorder(input: {
  readonly orderedIds: readonly string[];
  readonly keysById: ReadonlyMap<string, string | null | undefined>;
  readonly movedId: string;
}): ReadonlyArray<{ readonly id: string; readonly orderKey: string }> {
  return planOrderKeyReorder(input);
}

export function planActiveReorder(input: {
  readonly orderedIds: readonly string[];
  readonly keysById: ReadonlyMap<string, string | null | undefined>;
  readonly movedId: string;
  readonly topKey?: string | null | undefined;
}): ReadonlyArray<{ readonly id: string; readonly orderKey: string }> {
  return planOrderKeyReorder(input);
}

/**
 * Picks the key an heir inherits when a group's first member moves down, keeping the group heading
 * at its old slot even when other rows share the same key. Returns null if tied rows sit on both
 * sides (no single key can keep the heading between them).
 */
function resolveHeirOrderKey(
  sameTierIds: readonly string[],
  keysById: ReadonlyMap<string, string | null | undefined>,
  movedId: string,
  heirId: string,
  movedIndex: number,
  own: string,
): string | null {
  const isTie = (id: string) => id !== movedId && id !== heirId && keysById.get(id) === own;
  const above = sameTierIds.slice(0, movedIndex).some(isTie);
  const below = sameTierIds.slice(movedIndex + 1).some(isTie);
  if (!above && !below) return own;
  if (above && below) return null;
  let lower: string | null = null;
  let upper: string | null = null;
  for (const key of keysById.values()) {
    if (key == null) continue;
    if (key < own && (lower === null || key > lower)) lower = key;
    if (key > own && (upper === null || key < upper)) upper = key;
  }
  return above ? pinOrderKeyBetween(own, upper) : pinOrderKeyBetween(lower, own);
}

/**
 * Plans key writes for moving `movedId` before/after `targetId` within `sameTierIds`. When
 * moving a group's first member down, hands its anchor slot to the next group member (heir) so
 * interleaved non-group rows never jump above the group heading.
 */
export function planActiveTierReorder(input: {
  readonly sameTierIds: readonly string[];
  readonly keysById: ReadonlyMap<string, string | null | undefined>;
  readonly movedId: string;
  readonly targetId: string;
  readonly placement: "before" | "after";
  readonly topKey?: string | null | undefined;
  readonly groupMemberIds?: readonly string[] | undefined;
}): ReadonlyArray<{ readonly id: string; readonly orderKey: string }> {
  const { sameTierIds, keysById, movedId, targetId, placement, topKey, groupMemberIds } = input;
  if (movedId === targetId) return [];
  const movedIndex = sameTierIds.indexOf(movedId);
  if (movedIndex < 0 || !sameTierIds.includes(targetId)) return [];

  let currentBucketIndex = -1;
  if (groupMemberIds !== undefined) {
    currentBucketIndex = groupMemberIds.indexOf(movedId);
    const bucketWithoutMoved = groupMemberIds.filter((id) => id !== movedId);
    const bucketTargetIndex = bucketWithoutMoved.indexOf(targetId);
    if (currentBucketIndex < 0 || bucketTargetIndex < 0) return [];
    if (bucketTargetIndex + (placement === "after" ? 1 : 0) === currentBucketIndex) return [];
  }

  let heir: { readonly id: string; readonly orderKey: string } | null = null;
  if (groupMemberIds !== undefined && currentBucketIndex === 0 && groupMemberIds.length > 1) {
    const heirId = groupMemberIds[1]!;
    const own = keysById.get(movedId) ?? null;
    if (own !== null && sameTierIds.includes(heirId)) {
      const heirKey = resolveHeirOrderKey(sameTierIds, keysById, movedId, heirId, movedIndex, own);
      if (heirKey !== null) {
        heir = { id: heirId, orderKey: heirKey };
      }
    }
  }

  if (heir !== null) {
    const desired = sameTierIds.filter((id) => id !== movedId && id !== heir.id);
    desired.splice(movedIndex, 0, heir.id);
    const targetIndex = desired.indexOf(targetId);
    if (targetIndex < 0) return [];
    desired.splice(targetIndex + (placement === "after" ? 1 : 0), 0, movedId);
    const placedKeys = new Map(keysById);
    placedKeys.set(heir.id, heir.orderKey);
    const assignments = planOrderKeyReorder({
      orderedIds: desired,
      keysById: placedKeys,
      movedId,
      topKey,
    });
    if (assignments.length === 0) return [];
    if (assignments.length > 1 || assignments[0]!.id !== movedId) {
      return assignments;
    }
    const heirNeedsWrite = keysById.get(heir.id) !== heir.orderKey;
    return heirNeedsWrite ? [heir, ...assignments] : assignments;
  }

  const desired = sameTierIds.filter((id) => id !== movedId);
  const targetIndex = desired.indexOf(targetId);
  if (targetIndex < 0) return [];
  desired.splice(targetIndex + (placement === "after" ? 1 : 0), 0, movedId);
  return planOrderKeyReorder({
    orderedIds: desired,
    keysById,
    movedId,
    topKey,
  });
}

export function planPinnedMove(input: {
  readonly orderedIds: readonly string[];
  readonly keysById: ReadonlyMap<string, string | null | undefined>;
  readonly movedId: string;
  readonly direction: "up" | "down";
}): ReadonlyArray<{ readonly id: string; readonly orderKey: string }> | null {
  const from = input.orderedIds.indexOf(input.movedId);
  const to = input.direction === "up" ? from - 1 : from + 1;
  if (from < 0 || to < 0 || to >= input.orderedIds.length) return null;
  const desired = [...input.orderedIds];
  [desired[from], desired[to]] = [desired[to]!, desired[from]!];
  return planOrderKeyReorder({
    orderedIds: desired,
    keysById: input.keysById,
    movedId: input.movedId,
  });
}

export function planActiveMove(input: {
  readonly orderedIds: readonly string[];
  readonly keysById: ReadonlyMap<string, string | null | undefined>;
  readonly movedId: string;
  readonly direction: "up" | "down";
  readonly topKey?: string | null;
}): ReadonlyArray<{ readonly id: string; readonly orderKey: string }> | null {
  const from = input.orderedIds.indexOf(input.movedId);
  const to = input.direction === "up" ? from - 1 : from + 1;
  if (from < 0 || to < 0 || to >= input.orderedIds.length) return null;
  const desired = [...input.orderedIds];
  [desired[from], desired[to]] = [desired[to]!, desired[from]!];
  return planOrderKeyReorder({
    orderedIds: desired,
    keysById: input.keysById,
    movedId: input.movedId,
    topKey: input.topKey,
  });
}

export function sortPinnedThreads<
  T extends { id: string; createdAt: string; pinOrderKey?: string | null },
>(threads: readonly T[]): T[] {
  const keyed = threads.filter((thread) => thread.pinOrderKey != null);
  const keyless = threads.filter((thread) => thread.pinOrderKey == null);
  keyed.sort((left, right) =>
    left.pinOrderKey! < right.pinOrderKey!
      ? -1
      : left.pinOrderKey! > right.pinOrderKey!
        ? 1
        : left.id.localeCompare(right.id),
  );
  keyless.sort(
    (left, right) =>
      Date.parse(right.createdAt) - Date.parse(left.createdAt) || left.id.localeCompare(right.id),
  );
  return [...keyed, ...keyless];
}

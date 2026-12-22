import type { Thread } from "../types";

// The read model replaces message arrays on edits. Keep fallback timestamps
// outside the cache because a thread may update with no change to its history.
const latestUserTimes = new WeakMap<Thread["messages"], number | null>();

export function latestUserMessageTime(messages: Thread["messages"] | undefined): number | null {
  if (!messages?.length) return null;
  const cached = latestUserTimes.get(messages);
  if (cached !== undefined) return cached;
  let latest: number | null = null;
  for (const message of messages) {
    if (message.role !== "user") continue;
    const at = Date.parse(message.createdAt);
    if (Number.isFinite(at) && (latest === null || at > latest)) latest = at;
  }
  latestUserTimes.set(messages, latest);
  return latest;
}

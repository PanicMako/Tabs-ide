const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

type Unit = "minute" | "hour" | "day" | "week" | "month" | "year";

function elapsed(iso: string, now: number): { ms: number } | null {
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return null;
  return { ms: Math.max(0, now - time) };
}

function bucket(ms: number): { unit: Unit; value: number } | null {
  if (ms < 45_000) return null;
  if (ms < HOUR) return { unit: "minute", value: Math.max(1, Math.floor(ms / MINUTE)) };
  if (ms < DAY) return { unit: "hour", value: Math.floor(ms / HOUR) };
  const days = Math.floor(ms / DAY);
  if (days < 7) return { unit: "day", value: days };
  if (days < 35) return { unit: "week", value: Math.floor(days / 7) };
  if (days < 365) return { unit: "month", value: Math.floor(days / 30) };
  return { unit: "year", value: Math.floor(days / 365) };
}

const SHORT: Record<Unit, string> = {
  minute: "m",
  hour: "h",
  day: "d",
  week: "w",
  month: "mo",
  year: "y",
};

/** Compact relative time for dense rows: "now", "5m", "3h", "2d", "3w", "4mo", "2y". */
export function formatRelativeShort(iso: string, now: number = Date.now()): string {
  const gap = elapsed(iso, now);
  if (!gap) return "";
  const part = bucket(gap.ms);
  return part ? `${part.value}${SHORT[part.unit]}` : "now";
}

/** Sentence-friendly relative time: "just now", "3 days ago". */
export function formatRelativeLong(iso: string, now: number = Date.now()): string {
  const gap = elapsed(iso, now);
  if (!gap) return "";
  const part = bucket(gap.ms);
  if (!part) return "just now";
  return new Intl.RelativeTimeFormat("en", { numeric: "auto" }).format(-part.value, part.unit);
}

/** Up to two letters for a small avatar mark: "Avery Lee" is "AL", "octocat" is "OC". */
export function assigneeInitials(name: string): string {
  const parts = name
    .trim()
    .split(/[\s._-]+/)
    .filter(Boolean);
  if (parts.length === 0) return "";
  const letters =
    parts.length === 1
      ? Array.from(parts[0]!).slice(0, 2)
      : [Array.from(parts[0]!)[0]!, Array.from(parts[1]!)[0]!];
  return letters.join("").toLocaleUpperCase();
}

/** "12" or "12+" when more pages exist. */
export function issueCountLabel(count: number, hasMore: boolean): string {
  return `${count}${hasMore ? "+" : ""}`;
}

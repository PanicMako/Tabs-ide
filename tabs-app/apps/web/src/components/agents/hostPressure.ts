// Host pressure warning domain logic, ported from t3code-main
// (packages/contracts/src/resourceTelemetry.ts and
// packages/client-runtime/src/hostPressureDismissals.ts), adapted to the
// Tabs web app's plain TypeScript style. Pressure values themselves come from
// the environment's resource telemetry; these helpers only classify,
// select, and allow dismissing them.

export type HostPressureLevel = "none" | "elevated" | "severe";
export type HostPressureKind = "memory" | "disk" | "cpu" | "io";

export const HOST_PRESSURE_KINDS = ["memory", "disk", "cpu", "io"] as const;

export interface HostPressureAgent {
  /** Null for a process several threads share, such as a Codex app-server. */
  readonly threadId: string | null;
  readonly agent: string;
  readonly memoryBytes: number;
  readonly cpuCores: number | null;
}

export interface HostPressureSevereSince {
  readonly memory?: number;
  readonly disk?: number;
  readonly cpu?: number;
  readonly io?: number;
}

export interface HostPressureMacOSMemory {
  readonly since: number;
  readonly agentBytes: number | null;
}

export interface HostPressure {
  readonly memory: HostPressureLevel;
  readonly cpu: HostPressureLevel;
  readonly io: HostPressureLevel;
  readonly disk: HostPressureLevel;
  /** Free bytes on the fullest of the relevant volumes; null when unreadable. */
  readonly diskFreeBytes: number | null;
  /** The largest agents by the resource under pressure; empty while memory and CPU are calm. */
  readonly heaviestAgents: ReadonlyArray<HostPressureAgent>;
  /** Null when macOS reports pressure but Tabs is below the alert threshold or cannot be measured. */
  readonly macOSMemory?: HostPressureMacOSMemory | null;
  /** When each severe kind became severe; absent from servers that do not send it. */
  readonly severeSince?: HostPressureSevereSince;
}

export const CALM_HOST_PRESSURE: HostPressure = {
  memory: "none",
  cpu: "none",
  io: "none",
  disk: "none",
  diskFreeBytes: null,
  heaviestAgents: [],
};

const HOST_PRESSURE_RANK: Record<HostPressureLevel, number> = { none: 0, elevated: 1, severe: 2 };

/** Most severe of the four kinds. */
export function worstHostPressureLevel(pressure: HostPressure): HostPressureLevel {
  return [pressure.memory, pressure.cpu, pressure.io, pressure.disk].reduce((worst, level) =>
    HOST_PRESSURE_RANK[level] > HOST_PRESSURE_RANK[worst] ? level : worst,
  );
}

/** Most actionable first: memory and disk failures end turns, overload only slows them. */
export function severeHostPressureKinds(pressure: HostPressure): ReadonlyArray<HostPressureKind> {
  return HOST_PRESSURE_KINDS.filter((kind) => pressure[kind] === "severe");
}

/** macOS only measures agent memory. Linux ranks by the higher pressure, memory on a tie. */
export function hostPressureRanking(
  pressure: Pick<HostPressure, "cpu" | "memory" | "macOSMemory">,
): "memory" | "cpu" {
  if (pressure.macOSMemory) return "memory";
  return HOST_PRESSURE_RANK[pressure.cpu] > HOST_PRESSURE_RANK[pressure.memory] ? "cpu" : "memory";
}

/** Only severe kinds warn, plus memory while a macOS sample is elevated. */
export function hostPressureWarningKinds(pressure: HostPressure): ReadonlyArray<HostPressureKind> {
  const severe = severeHostPressureKinds(pressure);
  if (pressure.macOSMemory === null) return severe.filter((kind) => kind !== "memory");
  return pressure.macOSMemory && pressure.memory === "elevated" ? ["memory", ...severe] : severe;
}

/** The thread's agent when it is among the heaviest during a warning. */
export function hostPressureCulprit(
  pressure: HostPressure | undefined,
  threadId: string,
): HostPressureAgent | null {
  if (pressure === undefined) return null;
  if (!pressure.macOSMemory && pressure.memory !== "severe" && pressure.cpu !== "severe") {
    return null;
  }
  return pressure.heaviestAgents.find((agent) => agent.threadId === threadId) ?? null;
}

// Dismissals. A dismissal is tied to an episode: `since` is the time the severe
// kind began, so "hide until it clears" ends when the problem ends.

export interface HostPressureTarget {
  readonly environmentId: string;
  readonly pressure: HostPressure;
}

export type HostPressureHide = "untilClear" | "hour" | "tomorrow";

export interface HostPressureDismissal {
  readonly environmentId: string;
  readonly kind: HostPressureKind;
  /** The episode's start time; null from a server that does not send it. */
  readonly since: number | null;
  /** When it may show again, in epoch ms; null hides it until the episode ends. */
  readonly until: number | null;
}

export type HostPressureDismissals = ReadonlyArray<HostPressureDismissal>;

export interface ShownHostPressure extends HostPressureTarget {
  readonly kinds: ReadonlyArray<HostPressureKind>;
}

const HOUR_MS = 60 * 60 * 1000;

const episodeOf = (pressure: HostPressure, kind: HostPressureKind): number | null => {
  if (kind === "memory" && pressure.macOSMemory) return pressure.macOSMemory.since;
  return pressure.severeSince?.[kind] ?? null;
};

/**
 * Warning kinds not hidden. A timed hide lasts until its time; "until it clears"
 * covers one episode, so the problem returning, or a gap nobody watched, shows it again.
 */
export function shownHostPressureKinds(
  dismissals: HostPressureDismissals,
  target: HostPressureTarget,
  now: number,
): ReadonlyArray<HostPressureKind> {
  return hostPressureWarningKinds(target.pressure).filter(
    (kind) =>
      !dismissals.some(
        (dismissal) =>
          dismissal.environmentId === target.environmentId &&
          dismissal.kind === kind &&
          (dismissal.until === null
            ? dismissal.since === episodeOf(target.pressure, kind)
            : now < dismissal.until),
      ),
  );
}

/** Without episode times the end of a problem is unknowable, so only timed hides are offered. */
export function canHideHostPressureUntilClear(targets: ReadonlyArray<HostPressureTarget>): boolean {
  return targets.every((target) => target.pressure.severeSince !== undefined);
}

/** 9:00 the next local day, the default "Tomorrow" snooze. */
function tomorrowMorning(now: number): number {
  // The device's local calendar, outside any framework clock.
  const date = new Date(now);
  // Hour first: advancing a late time can land in a DST gap and roll into the day after.
  date.setHours(9, 0, 0, 0);
  date.setDate(date.getDate() + 1);
  return date.getTime();
}

/** A target with the kinds its notice displayed. */
export function hideHostPressure(
  dismissals: HostPressureDismissals,
  targets: ReadonlyArray<ShownHostPressure>,
  hide: HostPressureHide,
  now: number,
): HostPressureDismissals {
  const added = targets.flatMap((target) =>
    target.kinds.map((kind): HostPressureDismissal => {
      const since = episodeOf(target.pressure, kind);
      return {
        environmentId: target.environmentId,
        kind,
        since,
        until:
          hide === "tomorrow"
            ? tomorrowMorning(now)
            : hide === "hour" || since === null
              ? now + HOUR_MS
              : null,
      };
    }),
  );
  const replaced = (dismissal: HostPressureDismissal) =>
    added.some(
      (next) => next.environmentId === dismissal.environmentId && next.kind === dismissal.kind,
    );
  return [
    ...dismissals.filter(
      (dismissal) => !replaced(dismissal) && (dismissal.until === null || now < dismissal.until),
    ),
    ...added,
  ];
}

// Presentation copy, in the app's plain English.

export function hostPressureSummary(strained: ReadonlyArray<ShownHostPressure>): string {
  const count = strained.length;
  const kind = strained[0]!.kinds[0]!;
  if (strained.some((entry) => entry.kinds[0] !== kind)) {
    return `${count} machines need attention`;
  }
  switch (kind) {
    case "memory":
      return `${count} machines are low on memory`;
    case "disk":
      return `${count} machines are almost out of disk space`;
    case "io":
      return `${count} machines have disk I/O waits`;
    case "cpu":
      return `${count} machines are overloaded`;
  }
}

export function hostPressureTitle(kind: HostPressureKind, name: string | null): string {
  switch (kind) {
    case "memory":
      return name === null ? "Low on memory" : `${name} is low on memory`;
    case "disk":
      return name === null ? "Almost out of disk space" : `${name} is almost out of disk space`;
    case "io":
      return name === null ? "Disk I/O waits" : `Disk I/O waits on ${name}`;
    case "cpu":
      return name === null ? "Machine overloaded" : `${name} is overloaded`;
  }
}

/** Without a single machine's reading, the disk explanation leaves out the free space. */
export function hostPressureExplanation(
  kind: HostPressureKind,
  pressure: HostPressure | null,
  formatBytes: (bytes: number) => string,
): string {
  switch (kind) {
    case "memory":
      if (pressure?.macOSMemory) return macOSMemoryMessage(pressure.macOSMemory, formatBytes);
      return "Agents keep waiting while the system frees up memory, so they may stop responding. Stopping the largest agent helps the rest.";
    case "disk":
      return pressure === null || pressure.diskFreeBytes === null
        ? "Agents fail once the disk is full. Remove worktrees you no longer need."
        : `${formatBytes(pressure.diskFreeBytes)} left where Tabs keeps its data and worktrees. Agents fail once it is full. Remove worktrees you no longer need.`;
    case "cpu":
      return "Some tasks are waiting for a free CPU.";
    case "io":
      return "Some tasks are waiting for disk reads or writes.";
  }
}

export function macOSMemoryMessage(
  memory: HostPressureMacOSMemory,
  formatBytes: (bytes: number) => string,
): string {
  return memory.agentBytes === null
    ? "macOS can include local agents and their tools in Tabs's memory total."
    : `Local agents and their tools use about ${formatBytes(memory.agentBytes)}. macOS can include this in Tabs's memory total.`;
}

/** Memory or cores, whichever the server ranked agents by. */
export function hostPressureAgentUsage(
  agent: HostPressureAgent,
  rankedBy: "memory" | "cpu",
  formatBytes: (bytes: number) => string,
): string {
  return rankedBy === "memory" || agent.cpuCores === null
    ? formatBytes(agent.memoryBytes)
    : `${agent.cpuCores} ${agent.cpuCores === 1 ? "core" : "cores"}`;
}

// Selection. Only connected environments count: a disconnected machine's
// last sample is stale, not a current warning.

export interface StrainedHostPressure {
  readonly environmentId: string;
  readonly label: string;
  readonly pressure: HostPressure;
  readonly kinds: ReadonlyArray<HostPressureKind>;
}

export interface HostPressureSelectionInput {
  readonly environmentIds: ReadonlyArray<string>;
  readonly labels: ReadonlyMap<string, string>;
  readonly pressures: ReadonlyMap<string, HostPressure | undefined>;
  readonly connected: ReadonlySet<string>;
  readonly dismissals: HostPressureDismissals;
  readonly now: number;
}

/** The strained environments, most actionable first, with the kinds still shown. */
export function selectStrainedHostPressures(
  input: HostPressureSelectionInput,
): ReadonlyArray<StrainedHostPressure> {
  const strained: StrainedHostPressure[] = [];
  for (const environmentId of input.environmentIds) {
    // A disconnected machine's last sample is stale, not a current warning.
    if (!input.connected.has(environmentId)) continue;
    const pressure = input.pressures.get(environmentId);
    if (pressure === undefined) continue;
    const kinds = shownHostPressureKinds(input.dismissals, { environmentId, pressure }, input.now);
    if (kinds.length === 0) continue;
    strained.push({
      environmentId,
      label: input.labels.get(environmentId) ?? environmentId,
      pressure,
      kinds,
    });
  }
  return strained;
}

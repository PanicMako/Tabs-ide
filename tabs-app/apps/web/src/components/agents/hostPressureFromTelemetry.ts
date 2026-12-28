// Host pressure derivation from the Tabs host's own resource telemetry
// (HostResourcesSnapshot), ported from t3code-main
// apps/server/src/resourceTelemetry/HostResources.ts. Only signals the
// snapshot actually carries are graded; missing signals keep the previous
// (calm) level, so no warning is invented.

import type { HostResourcesSnapshot } from "@tabs/contracts";
import type { HostPressure, HostPressureLevel } from "./hostPressure";

export interface PressureSample {
  readonly memorySome: number | null;
  readonly memoryFull: number | null;
  readonly agentsMemoryFull: number | null;
  readonly memoryAvailableShare: number | null;
  readonly darwinMemoryLevel: number | null;
  readonly cpuSome: number | null;
  readonly ioFull: number | null;
  readonly loadPerCpu: number | null;
  readonly cpuIdle: number | null;
  readonly diskFreeBytes: number | null;
  readonly diskTotalBytes: number | null;
}

export interface PressureLevels {
  readonly memory: HostPressureLevel;
  readonly cpu: HostPressureLevel;
  readonly io: HostPressureLevel;
  readonly disk: HostPressureLevel;
}

export const CALM_PRESSURE_LEVELS: PressureLevels = {
  memory: "none",
  cpu: "none",
  io: "none",
  disk: "none",
};

const RANK = { none: 0, elevated: 1, severe: 2 } as const;
// A level is left only well below where it was entered, so it does not flicker.
const EXIT_RATIO = 0.4;
const SATURATED_CPU_IDLE = 0.1;
const SHORT_MEMORY_SHARE = 0.1;
const GiB = 1024 ** 3;

const worst = (levels: ReadonlyArray<HostPressureLevel>): HostPressureLevel =>
  levels.reduce((left, right) => (RANK[right] > RANK[left] ? right : left), "none");

function grade(
  previous: HostPressureLevel,
  value: number | null,
  elevated: number,
  severe: number,
): HostPressureLevel {
  if (value === null) return "none";
  const holds = (level: HostPressureLevel, threshold: number) =>
    value >= (RANK[previous] >= RANK[level] ? threshold * EXIT_RATIO : threshold);
  if (holds("severe", severe)) return "severe";
  return holds("elevated", elevated) ? "elevated" : "none";
}

const cpuPsiLevel = (previous: HostPressureLevel, cpuSome: number) =>
  grade(previous, cpuSome, 25, 60);

/**
 * Waiting work counts as CPU overload only while the CPUs are nearly all busy,
 * with the same hysteresis.
 */
function whileCpusBusy(
  previous: HostPressureLevel,
  level: HostPressureLevel,
  idle: number,
): HostPressureLevel {
  const busy = (at: HostPressureLevel) =>
    idle < (RANK[previous] >= RANK[at] ? SATURATED_CPU_IDLE / EXIT_RATIO : SATURATED_CPU_IDLE);
  if (level === "severe" && busy("severe")) return "severe";
  return level !== "none" && busy("elevated") ? "elevated" : "none";
}

function diskLevel(previous: HostPressureLevel, free: number, total: number): HostPressureLevel {
  const below = (level: HostPressureLevel, limit: number) =>
    free < (RANK[previous] >= RANK[level] ? limit * 1.25 : limit);
  if (below("severe", Math.min(5 * GiB, total * 0.05))) return "severe";
  return below("elevated", Math.min(20 * GiB, total * 0.15)) ? "elevated" : "none";
}

/**
 * `full` means every task waited. Unreadable kinds keep their level.
 */
export function nextPressureLevels(
  previous: PressureLevels,
  sample: PressureSample,
): PressureLevels {
  const memoryRead =
    sample.memorySome !== null ||
    sample.memoryFull !== null ||
    sample.agentsMemoryFull !== null ||
    sample.darwinMemoryLevel !== null;
  // No hysteresis: a raised memory level must not hold this gate open.
  const hostMemoryCounts =
    sample.memoryAvailableShare === null || sample.memoryAvailableShare < SHORT_MEMORY_SHARE;
  const memory = memoryRead
    ? worst([
        hostMemoryCounts
          ? grade(previous.memory, sample.memorySome, 10, Number.POSITIVE_INFINITY)
          : "none",
        hostMemoryCounts ? grade(previous.memory, sample.memoryFull, 2, 10) : "none",
        grade(previous.memory, sample.agentsMemoryFull, 5, 20),
        sample.darwinMemoryLevel === null
          ? "none"
          : sample.darwinMemoryLevel >= 4
            ? "severe"
            : sample.darwinMemoryLevel >= 2
              ? "elevated"
              : "none",
      ])
    : previous.memory;
  const cpu =
    sample.cpuSome !== null
      ? sample.cpuIdle === null
        ? cpuPsiLevel(previous.cpu, sample.cpuSome)
        : whileCpusBusy(previous.cpu, cpuPsiLevel(previous.cpu, sample.cpuSome), sample.cpuIdle)
      : sample.loadPerCpu !== null && sample.cpuIdle !== null
        ? whileCpusBusy(
            previous.cpu,
            grade(previous.cpu, sample.loadPerCpu, 1.5, 3),
            sample.cpuIdle,
          )
        : previous.cpu;
  const io = sample.ioFull === null ? previous.io : grade(previous.io, sample.ioFull, 10, 30);
  const disk =
    sample.diskFreeBytes === null || sample.diskTotalBytes === null
      ? previous.disk
      : diskLevel(previous.disk, sample.diskFreeBytes, sample.diskTotalBytes);
  return { memory, cpu, io, disk };
}

/** A snapshot older than this is stale, not a current warning. */
export const HOST_PRESSURE_MAX_SAMPLE_AGE_MS = 5 * 60_000;

export function pressureSampleFromSnapshot(snapshot: HostResourcesSnapshot): PressureSample {
  const totalMemoryBytes = snapshot.totalMemoryBytes;
  return {
    memorySome: null,
    memoryFull: null,
    agentsMemoryFull: null,
    memoryAvailableShare:
      totalMemoryBytes > 0 ? snapshot.availableMemoryBytes / totalMemoryBytes : null,
    darwinMemoryLevel: null,
    cpuSome: null,
    ioFull: null,
    loadPerCpu: null,
    cpuIdle: null,
    diskFreeBytes: null,
    diskTotalBytes: null,
  };
}

/**
 * Derives the host's HostPressure from its resource telemetry. Returns null
 * when the environment is disconnected or the snapshot is missing or stale.
 */
export function deriveHostPressureFromTelemetry(input: {
  readonly snapshot: HostResourcesSnapshot | null;
  readonly connected: boolean;
  readonly now: number;
}): HostPressure | null {
  // A disconnected machine's last sample is stale, not a current warning.
  if (!input.connected) return null;
  const snapshot = input.snapshot;
  if (snapshot === null) return null;
  if (input.now - snapshot.sampledAt > HOST_PRESSURE_MAX_SAMPLE_AGE_MS) return null;
  const sample = pressureSampleFromSnapshot(snapshot);
  const levels = nextPressureLevels(CALM_PRESSURE_LEVELS, sample);
  if (
    levels.memory === "none" &&
    levels.cpu === "none" &&
    levels.io === "none" &&
    levels.disk === "none"
  ) {
    return null;
  }
  return {
    memory: levels.memory,
    cpu: levels.cpu,
    io: levels.io,
    disk: levels.disk,
    diskFreeBytes: levels.disk === "none" ? null : sample.diskFreeBytes,
    heaviestAgents: [],
  };
}

import { describe, expect, it } from "vitest";
import type { HostResourcesSnapshot } from "@tabs/contracts";
import {
  HOST_PRESSURE_MAX_SAMPLE_AGE_MS,
  deriveHostPressureFromTelemetry,
  pressureSampleFromSnapshot,
} from "./hostPressureFromTelemetry";

const now = 1_000_000;

const snapshot = (sampledAt: number): HostResourcesSnapshot => ({
  sampledAt,
  cpuUtilization: null,
  cpuCount: 4,
  availableMemoryBytes: 4 * 1024 ** 3,
  totalMemoryBytes: 16 * 1024 ** 3,
});

describe("pressureSampleFromSnapshot", () => {
  it("carries the available memory share and no disk or PSI signals", () => {
    const sample = pressureSampleFromSnapshot(snapshot(now));
    expect(sample.memoryAvailableShare).toBe(0.25);
    expect(sample.memorySome).toBeNull();
    expect(sample.diskFreeBytes).toBeNull();
  });
});

describe("deriveHostPressureFromTelemetry", () => {
  it("returns null while the environment is disconnected", () => {
    expect(
      deriveHostPressureFromTelemetry({ snapshot: snapshot(now), connected: false, now }),
    ).toBeNull();
  });

  it("returns null without a snapshot", () => {
    expect(deriveHostPressureFromTelemetry({ snapshot: null, connected: true, now })).toBeNull();
  });

  it("returns null for a stale snapshot", () => {
    expect(
      deriveHostPressureFromTelemetry({
        snapshot: snapshot(now - HOST_PRESSURE_MAX_SAMPLE_AGE_MS - 1),
        connected: true,
        now,
      }),
    ).toBeNull();
  });

  it("returns null while the available telemetry is calm", () => {
    expect(
      deriveHostPressureFromTelemetry({ snapshot: snapshot(now), connected: true, now }),
    ).toBeNull();
  });

  it("accepts a snapshot exactly at the freshness boundary", () => {
    expect(
      deriveHostPressureFromTelemetry({
        snapshot: snapshot(now - HOST_PRESSURE_MAX_SAMPLE_AGE_MS),
        connected: true,
        now,
      }),
    ).toBeNull();
  });
});

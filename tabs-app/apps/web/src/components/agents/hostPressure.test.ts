import { describe, expect, it } from "vitest";
import {
  CALM_HOST_PRESSURE,
  canHideHostPressureUntilClear,
  hostPressureCulprit,
  hostPressureWarningKinds,
  hideHostPressure,
  selectStrainedHostPressures,
  shownHostPressureKinds,
  severeHostPressureKinds,
  type HostPressure,
  type HostPressureDismissal,
  type HostPressureSelectionInput,
  type HostPressureTarget,
  type ShownHostPressure,
} from "./hostPressure";

const HOUR = 60 * 60 * 1000;

const pressured = (overrides: Partial<HostPressure>): HostPressure => ({
  ...CALM_HOST_PRESSURE,
  ...overrides,
});

const shownOf = (pressure: HostPressure): ShownHostPressure => ({
  environmentId: "studio",
  pressure,
  kinds: hostPressureWarningKinds(pressure),
});

describe("host pressure kinds", () => {
  it("collects severe kinds and the macOS memory elevation", () => {
    const pressure = pressured({
      memory: "severe",
      cpu: "elevated",
      disk: "elevated",
      io: "severe",
      macOSMemory: { since: 1_000, agentBytes: null },
    });
    expect(severeHostPressureKinds(pressure)).toEqual(["memory", "io"]);
    expect(hostPressureWarningKinds(pressure)).toEqual(["memory", "io"]);
  });

  it("excludes elevated disk and cpu without a macOS memory reading", () => {
    const pressure = pressured({ disk: "elevated", cpu: "elevated" });
    expect(hostPressureWarningKinds(pressure)).toEqual([]);
  });

  it("attributes the culprit only while a warning is active", () => {
    const withAgents = pressured({
      memory: "severe",
      heaviestAgents: [
        { threadId: "thread-1", agent: "claude", memoryBytes: 1_000, cpuCores: null },
      ],
    });
    expect(hostPressureCulprit(withAgents, "thread-1")).toEqual(withAgents.heaviestAgents[0]);
    expect(hostPressureCulprit(withAgents, "thread-2")).toBeNull();
    expect(hostPressureCulprit(CALM_HOST_PRESSURE, "thread-1")).toBeNull();
    expect(hostPressureCulprit(undefined, "thread-1")).toBeNull();
  });
});

describe("host pressure dismissals", () => {
  it("hides until the problem clears, then shows its return", () => {
    const overloaded = pressured({ cpu: "severe", severeSince: { cpu: 1_000 } });
    const target: HostPressureTarget = { environmentId: "studio", pressure: overloaded };
    const hidden = hideHostPressure([], [shownOf(overloaded)], "untilClear", 5_000);
    expect(shownHostPressureKinds(hidden, target, 5_000 + 48 * HOUR)).toEqual([]);
    const returned = pressured({ cpu: "severe", severeSince: { cpu: 90_000 } });
    expect(
      shownHostPressureKinds(hidden, { environmentId: "studio", pressure: returned }, 100_000),
    ).toEqual(["cpu"]);
  });

  it("shows a timed hide again once its time passes", () => {
    const overloaded = pressured({ cpu: "severe", severeSince: { cpu: 1_000 } });
    const hidden = hideHostPressure([], [shownOf(overloaded)], "hour", 5_000);
    expect(
      shownHostPressureKinds(
        hidden,
        { environmentId: "studio", pressure: overloaded },
        5_000 + HOUR - 1,
      ),
    ).toEqual([]);
    expect(
      shownHostPressureKinds(
        hidden,
        { environmentId: "studio", pressure: overloaded },
        5_000 + HOUR,
      ),
    ).toEqual(["cpu"]);
  });

  it("keeps Tomorrow on the next local day", () => {
    const overloaded = pressured({ cpu: "severe", severeSince: { cpu: 1_000 } });
    const hidden = hideHostPressure([], [shownOf(overloaded)], "tomorrow", 5_000);
    const until = hidden[0]!.until;
    expect(until).not.toBeNull();
    expect(
      shownHostPressureKinds(hidden, { environmentId: "studio", pressure: overloaded }, until! - 1),
    ).toEqual([]);
    expect(
      shownHostPressureKinds(hidden, { environmentId: "studio", pressure: overloaded }, until!),
    ).toEqual(["cpu"]);
  });

  it("keeps showing a different problem on the same machine", () => {
    const overloaded = pressured({ cpu: "severe", severeSince: { cpu: 1_000 } });
    const hidden = hideHostPressure([], [shownOf(overloaded)], "untilClear", 5_000);
    const alsoFull = pressured({
      cpu: "severe",
      disk: "severe",
      severeSince: { cpu: 1_000, disk: 6_000 },
    });
    expect(
      shownHostPressureKinds(hidden, { environmentId: "studio", pressure: alsoFull }, 7_000),
    ).toEqual(["disk"]);
  });

  it("only offers until it clears when episode times exist", () => {
    const withoutEpisodes = pressured({ memory: "severe" });
    expect(canHideHostPressureUntilClear([targetOf(withoutEpisodes)])).toBe(false);
    const withEpisodes = pressured({ cpu: "severe", severeSince: { cpu: 1_000 } });
    expect(canHideHostPressureUntilClear([targetOf(withEpisodes)])).toBe(true);
  });
});

function targetOf(pressure: HostPressure): HostPressureTarget {
  return { environmentId: "studio", pressure };
}

describe("selectStrainedHostPressures", () => {
  const now = 100_000;

  it("shows only connected machines with unhidden warning kinds", () => {
    const strainedPressure = pressured({
      memory: "severe",
      severeSince: { memory: 1_000 },
    });
    const inputs = {
      environmentIds: ["a", "b", "c"],
      labels: new Map([
        ["a", "A"],
        ["b", "B"],
        ["c", "C"],
      ]),
      pressures: new Map<string, HostPressure | undefined>([
        ["a", strainedPressure],
        ["b", CALM_HOST_PRESSURE],
        ["c", strainedPressure],
      ]),
      connected: new Set(["a", "b"]),
      dismissals: [],
      now,
    };
    const strained = selectStrainedHostPressures(inputs);
    expect(strained.map((entry) => entry.environmentId)).toEqual(["a"]);
    expect(strained[0]!.kinds).toEqual(["memory"]);
    expect(strained[0]!.label).toBe("A");
  });

  it("drops a kind the user hid, even for a machine still under pressure", () => {
    const pressuredPressure = pressured({ disk: "severe", severeSince: { disk: 1_000 } });
    const inputs: HostPressureSelectionInput = {
      environmentIds: ["a"],
      labels: new Map([["a", "A"]]),
      pressures: new Map<string, HostPressure | undefined>([["a", pressuredPressure]]),
      connected: new Set(["a"]),
      dismissals: [
        {
          environmentId: "a",
          kind: "disk",
          since: 1_000,
          until: null,
        } satisfies HostPressureDismissal,
      ],
      now,
    };
    expect(selectStrainedHostPressures(inputs)).toEqual([]);
  });
});

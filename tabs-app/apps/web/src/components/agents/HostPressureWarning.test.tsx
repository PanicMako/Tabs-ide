import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CALM_HOST_PRESSURE, selectStrainedHostPressures, type HostPressure } from "./hostPressure";
import { HostPressureThreadNote, HostPressureWarning } from "./HostPressureWarning";

const now = 100_000;

const buildStrained = () => {
  const pressure: HostPressure = {
    ...CALM_HOST_PRESSURE,
    memory: "severe",
    severeSince: { memory: 1_000 },
  };
  const inputs = {
    environmentIds: ["a"],
    labels: new Map([["a", "A"]]),
    pressures: new Map<string, HostPressure | undefined>([["a", pressure]]),
    connected: new Set(["a"]),
    dismissals: [],
    now,
  };
  return selectStrainedHostPressures(inputs);
};

describe("HostPressureWarning", () => {
  it("renders nothing without strained machines", () => {
    const html = renderToStaticMarkup(
      <HostPressureWarning strained={[]} formatBytes={(bytes) => `${bytes} bytes`} />,
    );
    expect(html).toBe("");
  });

  it("renders each strained machine's kinds and copy", () => {
    const strained = buildStrained();
    expect(strained.length).toBe(1);
    const html = renderToStaticMarkup(
      <HostPressureWarning strained={strained} formatBytes={(bytes) => `${bytes} bytes`} />,
    );
    expect(html).toContain("A");
    expect(html).toContain("A is low on memory");
  });
});

describe("HostPressureThreadNote", () => {
  it("renders nothing without a pressure or when the thread is not a culprit", () => {
    expect(
      renderToStaticMarkup(
        <HostPressureThreadNote
          threadId="thread-1"
          pressure={undefined}
          connected
          formatBytes={(bytes) => `${bytes} bytes`}
        />,
      ),
    ).toBe("");
  });

  it("explains the usage while the machine is low on memory", () => {
    const pressure: HostPressure = {
      ...CALM_HOST_PRESSURE,
      memory: "severe",
      heaviestAgents: [
        { threadId: "thread-1", agent: "claude", memoryBytes: 1_000, cpuCores: null },
      ],
    };
    const html = renderToStaticMarkup(
      <HostPressureThreadNote
        threadId="thread-1"
        pressure={pressure}
        connected
        formatBytes={(bytes) => `${bytes} bytes`}
      />,
    );
    expect(html).toContain("Using 1000 bytes while this machine is low on memory.");
  });
});

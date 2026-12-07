import { describe, expect, it } from "vitest";

import {
  classifySshEnvironmentDescriptor,
  decodeT3ServerConfig,
  decodeT3ServerConfigStreamEvent,
} from "./sshEnvironmentCompatibility";

const descriptor = {
  environmentId: "ssh-test",
  label: "Remote server",
  platform: { os: "linux", arch: "x64" },
  serverVersion: "0.1.12",
  capabilities: {},
};
const stockT3 = { ...descriptor, orchestrationProtocolVersion: 2 };

describe("SSH environment welcome", () => {
  it.each([
    {
      case: "marked Tabs with a newer version",
      input: { ...descriptor, serverVersion: "4.0.1", capabilities: { tabsOrchestration: true } },
      kind: "tabs",
    },
    { case: "stock T3 0.1.12", input: stockT3, kind: "t3" },
    { case: "stock T3 JSON", input: JSON.stringify(stockT3), kind: "t3" },
  ])("accepts $case", ({ input, kind }) => {
    expect(classifySshEnvironmentDescriptor(input).environmentKind).toBe(kind);
  });

  it.each([
    {
      case: "missing protocol",
      input: descriptor,
      message:
        "This T3 Code server does not report a protocol version. Update T3 Code on that machine.",
    },
    {
      case: "unknown protocol",
      input: { ...stockT3, orchestrationProtocolVersion: 3 },
      message:
        "T3 Code 0.1.12 (protocol 3) has not been tested with Tabs. Supported: 0.1.12 (protocol 2).",
    },
    {
      case: "untested T3 version",
      input: { ...stockT3, serverVersion: "0.1.13" },
      message:
        "T3 Code 0.1.13 (protocol 2) has not been tested with Tabs. Supported: 0.1.12 (protocol 2).",
    },
    {
      case: "untested prerelease version",
      input: { ...stockT3, serverVersion: "0.1.12-alpha.1" },
      message:
        "T3 Code 0.1.12-alpha.1 (protocol 2) has not been tested with Tabs. Supported: 0.1.12 (protocol 2).",
    },
    {
      case: "malformed JSON",
      input: "{broken",
      message: "The SSH server returned an invalid environment descriptor.",
    },
    {
      case: "invalid descriptor fields",
      input: { ...stockT3, platform: null },
      message: "The SSH server returned an invalid environment descriptor.",
    },
    {
      case: "an explicit false Tabs marker",
      input: { ...stockT3, capabilities: { tabsOrchestration: false } },
      message: "The SSH server returned an invalid environment descriptor.",
    },
  ])("refuses $case", ({ input, message }) => {
    expect(() => classifySshEnvironmentDescriptor(input)).toThrow(message);
  });
});

describe("stock T3 server configuration", () => {
  const config = {
    environment: stockT3,
    auth: {
      policy: "loopback-browser",
      bootstrapMethods: ["one-time-token"],
      sessionMethods: ["bearer-access-token"],
      sessionCookieName: "t3session",
    },
    cwd: "/project",
    keybindingsConfigPath: "/home/.t3/keybindings.json",
    keybindings: [],
    issues: [],
    providers: [],
    availableEditors: [],
    observability: {
      logsDirectoryPath: "/home/.t3/logs",
      localTracingEnabled: false,
      otlpTracesEnabled: false,
      otlpMetricsEnabled: false,
    },
    settings: { agentFeedback: { mode: "on-request" } },
  };

  it("decodes the handshake response and configuration snapshot with stock feedback settings", () => {
    expect(decodeT3ServerConfig(config).settings.agentFeedback).toBe("on-request");
    expect(decodeT3ServerConfigStreamEvent({ version: 1, type: "snapshot", config })).toMatchObject(
      { type: "snapshot", config: { settings: { agentFeedback: "on-request" } } },
    );
  });

  it("uses the stock feedback default when the mode is omitted", () => {
    expect(
      decodeT3ServerConfig({ ...config, settings: { agentFeedback: {} } }).settings.agentFeedback,
    ).toBe("off");
  });

  it("decodes stock settings changes throughout the configuration stream", () => {
    expect(
      decodeT3ServerConfigStreamEvent({
        version: 1,
        type: "settingsUpdated",
        payload: { settings: { agentFeedback: { mode: "auto" } } },
      }),
    ).toMatchObject({ type: "settingsUpdated", payload: { settings: { agentFeedback: "auto" } } });
  });
});

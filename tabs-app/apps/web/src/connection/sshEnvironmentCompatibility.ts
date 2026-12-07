import {
  ExecutionEnvironmentDescriptor,
  ServerConfig,
  ServerConfigStreamEvent,
} from "@tabs/contracts";
import * as Schema from "effect/Schema";

export type SshEnvironmentKind = "tabs" | "t3";

// Vendored t3code-main, t3 0.1.12, protocol 2. Confirmed with the stock loopback
// binary on 2026-11-30. Unverified over SSH.
export const TESTED_T3_PROTOCOL_VERSIONS: readonly number[] = [2];
const TESTED_T3_SERVER_VERSIONS: readonly string[] = ["0.1.12"];

const decodeDescriptor = Schema.decodeUnknownSync(ExecutionEnvironmentDescriptor);
const decodeDescriptorJson = Schema.decodeUnknownSync(
  Schema.fromJsonString(ExecutionEnvironmentDescriptor),
);
const decodeServerConfig = Schema.decodeUnknownSync(ServerConfig);
const decodeServerConfigStreamEvent = Schema.decodeUnknownSync(ServerConfigStreamEvent);

export function classifySshEnvironmentDescriptor(input: unknown): {
  readonly descriptor: ExecutionEnvironmentDescriptor;
  readonly environmentKind: SshEnvironmentKind;
} {
  let descriptor: ExecutionEnvironmentDescriptor;
  try {
    descriptor = typeof input === "string" ? decodeDescriptorJson(input) : decodeDescriptor(input);
  } catch {
    throw new Error("The SSH server returned an invalid environment descriptor.");
  }
  if (descriptor.capabilities.tabsOrchestration === true) {
    return { descriptor, environmentKind: "tabs" };
  }
  if (descriptor.capabilities.tabsOrchestration === false) {
    throw new Error("The SSH server returned an invalid environment descriptor.");
  }
  const { orchestrationProtocolVersion, serverVersion } = descriptor;
  if (orchestrationProtocolVersion === undefined) {
    throw new Error(
      "This T3 Code server does not report a protocol version. Update T3 Code on that machine.",
    );
  }
  if (
    !TESTED_T3_PROTOCOL_VERSIONS.includes(orchestrationProtocolVersion) ||
    !TESTED_T3_SERVER_VERSIONS.includes(serverVersion)
  ) {
    throw new Error(
      `T3 Code ${serverVersion} (protocol ${orchestrationProtocolVersion}) has not been tested with Tabs. Supported: ${TESTED_T3_SERVER_VERSIONS.join(", ")} (protocol ${TESTED_T3_PROTOCOL_VERSIONS.join(", ")}).`,
    );
  }
  return { descriptor, environmentKind: "t3" };
}

export function verifySshEnvironment(
  descriptor: ExecutionEnvironmentDescriptor,
  environmentKind: SshEnvironmentKind,
  expectedEnvironmentId?: string,
  expectedKind?: SshEnvironmentKind,
): void {
  if (expectedEnvironmentId !== undefined && descriptor.environmentId !== expectedEnvironmentId) {
    throw new Error("The SSH server is a different environment. Add it in Connections to use it.");
  }
  if (expectedKind !== undefined && environmentKind !== expectedKind) {
    throw new Error(
      "The SSH server changed between Tabs and T3 Code. Add it in Connections to use it.",
    );
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeT3Settings(value: unknown): unknown {
  if (!isRecord(value) || !isRecord(value.settings) || !isRecord(value.settings.agentFeedback)) {
    return value;
  }
  // Stock T3 0.1.12 wraps the feedback mode in an object.
  const { mode = "off" } = value.settings.agentFeedback;
  return {
    ...value,
    settings: { ...value.settings, agentFeedback: mode },
  };
}

export function decodeT3ServerConfig(value: unknown): ServerConfig {
  return decodeServerConfig(normalizeT3Settings(value));
}

export function decodeT3ServerConfigStreamEvent(value: unknown): ServerConfigStreamEvent {
  if (isRecord(value)) {
    if (value.type === "snapshot") {
      return decodeServerConfigStreamEvent({ ...value, config: normalizeT3Settings(value.config) });
    }
    if (value.type === "settingsUpdated") {
      return decodeServerConfigStreamEvent({
        ...value,
        payload: normalizeT3Settings(value.payload),
      });
    }
  }
  return decodeServerConfigStreamEvent(value);
}

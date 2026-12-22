import { WS_METHODS } from "@tabs/contracts";
import * as Arr from "effect/Array";
import { isObject } from "effect/Predicate";
import type { RpcServer } from "effect/unstable/rpc";

// Stock T3 Code mobile uses the same orchestration protocol, but only supports
// turn/paragraph streaming and wraps the feedback mode in a settings object.
// Translate *after* Tabs has redacted and encoded settings. Never change a stored
// preference, a different connection's view, or a thread's arbitrary content.
function streamingMode(settings: Record<string, unknown>) {
  return settings.responseStreamingMode === "token"
    ? { ...settings, responseStreamingMode: "paragraph" }
    : settings;
}

function mobileSettings(value: unknown) {
  if (!isObject(value)) return value;
  const overrides = value.projectSettingsOverrides;
  return {
    ...streamingMode(value),
    ...(typeof value.agentFeedback === "string"
      ? { agentFeedback: { mode: value.agentFeedback } }
      : {}),
    ...(isObject(overrides)
      ? {
          projectSettingsOverrides: Object.fromEntries(
            Object.entries(overrides).map(([id, patch]) => [
              id,
              isObject(patch) ? streamingMode(patch) : patch,
            ]),
          ),
        }
      : {}),
  };
}

function mobileConfig(value: unknown) {
  return isObject(value) && "settings" in value
    ? { ...value, settings: mobileSettings(value.settings) }
    : value;
}

function mobileEvent(value: unknown) {
  if (!isObject(value)) return value;
  if (value.type === "snapshot") return { ...value, config: mobileConfig(value.config) };
  if (value.type === "settingsUpdated") return { ...value, payload: mobileConfig(value.payload) };
  return value;
}

function tabsUpdate(payload: unknown) {
  if (!isObject(payload) || !isObject(payload.patch) || !isObject(payload.patch.agentFeedback)) {
    return payload;
  }
  const mode = payload.patch.agentFeedback.mode;
  return typeof mode === "string"
    ? { ...payload, patch: { ...payload.patch, agentFeedback: mode } }
    : payload;
}

/** Presentation only. The usual RPC schemas, middleware and scope checks still apply. */
export function withMobileSettings(
  protocol: RpcServer.Protocol["Service"],
): RpcServer.Protocol["Service"] {
  const pending = new Map<string, string>();
  return {
    ...protocol,
    run: (write) =>
      protocol.run((clientId, message) => {
        if (message._tag === "Interrupt") pending.delete(`${clientId}:${message.requestId}`);
        if (message._tag !== "Request") return write(clientId, message);
        const { tag } = message;
        if (
          !message.isNotification &&
          (tag === WS_METHODS.subscribeServerConfig ||
            tag === WS_METHODS.serverGetConfig ||
            tag === WS_METHODS.serverGetSettings ||
            tag === WS_METHODS.serverUpdateSettings)
        )
          pending.set(`${clientId}:${message.id}`, tag);
        return write(
          clientId,
          tag === WS_METHODS.serverUpdateSettings
            ? { ...message, payload: tabsUpdate(message.payload) }
            : message,
        );
      }),
    send: (clientId, response, transferables) => {
      if (response._tag === "Chunk" || response._tag === "Exit") {
        const key = `${clientId}:${response.requestId}`;
        const method = pending.get(key);
        if (response._tag === "Chunk" && method === WS_METHODS.subscribeServerConfig) {
          return protocol.send(
            clientId,
            { ...response, values: Arr.map(response.values, mobileEvent) },
            transferables,
          );
        }
        if (response._tag === "Exit" && method) {
          pending.delete(key);
          if (response.exit._tag === "Success") {
            const project = method === WS_METHODS.serverGetConfig ? mobileConfig : mobileSettings;
            return protocol.send(
              clientId,
              { ...response, exit: { ...response.exit, value: project(response.exit.value) } },
              transferables,
            );
          }
        }
      }
      return protocol.send(clientId, response, transferables);
    },
  };
}

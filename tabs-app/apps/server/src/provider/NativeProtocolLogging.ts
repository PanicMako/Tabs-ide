import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { errorTag } from "@tabs/shared/observability";

export function structuralProtocolMethod(value: string): string {
  return value.length <= 128 && /^[A-Za-z][A-Za-z0-9._:/-]*$/.test(value) ? value : "unknown";
}

// A replayed SDK result can contain window pixels and text without a preceding
// named tool call. Denials and summaries can repeat the same inputs. Select
// only lifecycle fields before traversing any content, even for tiny frames.
export function summarizeClaudeSdkMessage(message: SDKMessage) {
  return {
    type: message.type,
    ...("subtype" in message ? { subtype: message.subtype } : {}),
    ...("uuid" in message ? { uuid: message.uuid } : {}),
    session_id: message.session_id,
    ...(message.type === "stream_event" ? { event: { type: message.event.type } } : {}),
    ...(message.type === "result"
      ? {
          is_error: message.is_error,
          num_turns: message.num_turns,
          terminal_reason: message.terminal_reason,
          stop_reason: message.stop_reason,
        }
      : {}),
  };
}

/**
 * Retain only bounded structural metadata for native protocol diagnostics.
 * Provider payload values may contain prompts, credentials, or arbitrarily
 * large tool output and must never be copied into the observability stream.
 */
export function summarizeNativeProtocolPayload(
  payload: unknown,
): Readonly<Record<string, unknown>> {
  if (payload === null) return { valueType: "null" };
  if (typeof payload === "string") {
    return { valueType: "string", byteLength: new TextEncoder().encode(payload).byteLength };
  }
  if (payload instanceof Uint8Array) {
    return { valueType: "bytes", byteLength: payload.byteLength };
  }
  if (Array.isArray(payload)) {
    return { valueType: "array", itemCount: payload.length };
  }
  if (typeof payload !== "object") {
    return { valueType: typeof payload };
  }

  try {
    const record = payload as Record<string, unknown>;
    return {
      valueType: "object",
      fieldCount: Object.keys(record).length,
      ...(typeof record._tag === "string" ? { messageTag: errorTag(record) } : {}),
      ...(typeof record.tag === "string" ? { method: structuralProtocolMethod(record.tag) } : {}),
    };
  } catch {
    return { valueType: "object" };
  }
}

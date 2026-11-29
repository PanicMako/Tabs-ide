import {
  EXTENSION_NOTEBOOK_MAX_OPS,
  EXTENSION_NOTEBOOK_MAX_TEXT,
  EXTENSION_NOTEBOOK_PATHS,
} from "@tabs/shared/extensionNotebook";

export interface ExtensionNotebookCall {
  readonly path: string;
  readonly body: Record<string, unknown>;
  readonly timeoutMs: number;
}

/**
 * Validates what the extension preload sent over IPC and maps it to a broker route. The project is
 * not part of the request: the host adds the active view's project after authorization.
 */
export function parseExtensionNotebookRequest(request: unknown): ExtensionNotebookCall {
  if (!request || typeof request !== "object" || Array.isArray(request)) {
    throw new Error("Invalid notebook request.");
  }
  const { kind } = request as { kind?: unknown };
  if (kind === "list") {
    return { path: EXTENSION_NOTEBOOK_PATHS.list, body: {}, timeoutMs: 10_000 };
  }
  if (kind === "models") {
    return { path: EXTENSION_NOTEBOOK_PATHS.models, body: {}, timeoutMs: 10_000 };
  }
  if (kind === "apply") {
    const { ops } = request as { ops?: unknown };
    if (!Array.isArray(ops) || ops.length > EXTENSION_NOTEBOOK_MAX_OPS) {
      throw new Error(`Send at most ${EXTENSION_NOTEBOOK_MAX_OPS} notebook changes at a time.`);
    }
    return { path: EXTENSION_NOTEBOOK_PATHS.apply, body: { ops }, timeoutMs: 20_000 };
  }
  if (kind === "delegate") {
    const { input } = request as { input?: unknown };
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      throw new Error("Invalid task.");
    }
    const { text, model } = input as { text?: unknown; model?: unknown };
    if (
      typeof text !== "string" ||
      text.trim().length === 0 ||
      text.length > EXTENSION_NOTEBOOK_MAX_TEXT
    ) {
      throw new Error(`Task text must be 1 to ${EXTENSION_NOTEBOOK_MAX_TEXT} characters.`);
    }
    return {
      path: EXTENSION_NOTEBOOK_PATHS.delegate,
      body: model === undefined ? { text } : { text, model },
      timeoutMs: 60_000,
    };
  }
  throw new Error("Invalid notebook request.");
}

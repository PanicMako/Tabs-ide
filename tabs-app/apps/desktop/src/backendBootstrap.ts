import type { Writable } from "node:stream";
import type { ChildProcess } from "node:child_process";
import { DESKTOP_STOP_PHYSICAL_INPUT, type DesktopBackendBootstrap } from "@tabs/contracts";

const COMMIT_HASH_PATTERN = /^[0-9a-f]{7,40}$/i;
const COMMIT_HASH_DISPLAY_LENGTH = 12;

export const AGENT_STOP_ALL_ACCELERATOR = "CommandOrControl+Alt+Shift+X";

/** Report the shortcut for this desktop only while it can reach the backend. */
export function physicalInputStopShortcut(
  child: Pick<ChildProcess, "connected"> | null,
  isRegistered: (accelerator: string) => boolean,
  platform: NodeJS.Platform = process.platform,
) {
  if (!child?.connected || !isRegistered(AGENT_STOP_ALL_ACCELERATOR)) return null;
  return platform === "darwin" ? "Cmd+Option+Shift+X" : "Ctrl+Alt+Shift+X";
}

// Keep the bootstrap and telemetry pipes at descriptors 3 and 4.
export const backendStdio = [
  "ignore",
  "pipe",
  "pipe",
  "pipe",
  "pipe",
  "ipc",
] satisfies import("node:child_process").StdioOptions;

/** Reach the controller even with no active conversation or a stalled renderer.
 * Never queue a shortcut for a replacement backend. */
export function stopBackendPhysicalInput(
  child: Pick<ChildProcess, "connected" | "send"> | null,
  onError: () => void,
) {
  if (!child?.connected) return;
  try {
    child.send(DESKTOP_STOP_PHYSICAL_INPUT, (error) => {
      if (error) onError();
    });
  } catch {
    onError();
  }
}

export function normalizeCommitHash(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  if (!COMMIT_HASH_PATTERN.test(trimmed)) {
    return null;
  }
  return trimmed.toLowerCase();
}

export function formatAboutCommitHash(value: unknown): string | null {
  const full = normalizeCommitHash(value);
  return full === null ? null : full.slice(0, COMMIT_HASH_DISPLAY_LENGTH);
}

export function resolveBackendCommitHash(input: {
  readonly envCommitHash: unknown;
  readonly embeddedCommitHash: unknown;
  readonly isPackaged: boolean;
}): string | null {
  const envCommit = normalizeCommitHash(input.envCommitHash);
  if (envCommit) {
    return envCommit;
  }
  if (!input.isPackaged) {
    return null;
  }
  return normalizeCommitHash(input.embeddedCommitHash);
}

/** Let Node load the backend while the shell resolves, then release startup. */
export async function writeBackendBootstrap(
  stream: Writable,
  ready: Promise<unknown>,
  payload: () => DesktopBackendBootstrap,
  onError: (error: unknown) => void,
): Promise<void> {
  // The child may exit (or be stopped) before environment resolution finishes.
  stream.once("error", onError);
  try {
    await ready;
    if (stream.destroyed || stream.writableEnded) return;
    stream.end(`${JSON.stringify(payload())}\n`);
  } catch (error) {
    onError(error);
  }
}

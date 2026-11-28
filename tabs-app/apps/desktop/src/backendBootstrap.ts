import type { Writable } from "node:stream";
import type { DesktopBackendBootstrap } from "@tabs/contracts";

const COMMIT_HASH_PATTERN = /^[0-9a-f]{7,40}$/i;
const COMMIT_HASH_DISPLAY_LENGTH = 12;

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

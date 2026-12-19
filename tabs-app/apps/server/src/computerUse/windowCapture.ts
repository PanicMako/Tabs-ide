import * as Fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { ComputerUseError } from "./ComputerUseError.ts";
import { MAX_CAPTURE_BYTES } from "./windowImage.ts";

const captureFailure = (message: string) =>
  new ComputerUseError({ code: "screenshot_failed", message });

// Finish the write before the surrounding scope cleans up on interruption. The output path
// is always new, so it never inherits a runtime-created file's permissions or raw pixels.
export function saveWindowImage(path: string, base64: string) {
  return Effect.uninterruptible(
    Effect.tryPromise({
      try: () => Fs.writeFile(path, base64, { encoding: "base64", flag: "wx", mode: 0o600 }),
      catch: () => captureFailure("Could not save the window image."),
    }),
  );
}

async function readCapture(path: string) {
  const entry = await Fs.lstat(path);
  if (!entry.isFile() || entry.nlink !== 1 || !entry.size || entry.size > MAX_CAPTURE_BYTES) {
    throw new Error("Invalid window capture.");
  }
  const flags =
    Fs.constants.O_RDONLY | (Fs.constants.O_NOFOLLOW ?? 0) | (Fs.constants.O_NONBLOCK ?? 0);
  const handle = await Fs.open(path, flags);
  try {
    const file = await handle.stat();
    if (
      entry.dev !== file.dev ||
      entry.ino !== file.ino ||
      file.size !== entry.size ||
      file.nlink !== 1
    ) {
      throw new Error("Window capture was replaced.");
    }
    // Bound the read itself, even if a misbehaving runtime continues writing after it exits.
    const bytes = Buffer.allocUnsafeSlow(file.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) throw new Error("Incomplete window capture.");
      offset += bytesRead;
    }
    if ((await handle.stat()).size !== bytes.length) throw new Error("Window capture changed.");
    return bytes;
  } finally {
    await handle.close();
  }
}

const removeCapture = (dir: string) => Fs.rm(dir, { recursive: true, force: true, maxRetries: 2 });

/** A failed, cancelled or inline-only request must not leave a PNG on disk. */
export function withWindowCapture<A, R>(
  capture: (path: string) => Effect.Effect<R, ComputerUseError>,
  use: (bytes: Buffer, path: string, result: R) => Effect.Effect<A, ComputerUseError>,
  save = false,
) {
  return Effect.acquireUseRelease(
    Effect.tryPromise({
      try: () => Fs.mkdtemp(join(tmpdir(), "tabs-computer-use-")),
      catch: () => captureFailure("Could not create a private capture folder."),
    }),
    (dir) =>
      Effect.gen(function* () {
        const staging = join(dir, "raw");
        yield* Effect.uninterruptible(
          Effect.tryPromise({
            try: () => Fs.mkdir(staging, { mode: 0o700 }),
            catch: () => captureFailure("Could not create a private capture folder."),
          }),
        );
        const path = join(staging, "window.png");
        const result = yield* capture(path);
        const bytes = yield* Effect.uninterruptible(
          Effect.tryPromise({
            try: async () => {
              const raw = await readCapture(path);
              // A runtime can briefly stage sibling files. Keep none, even for saved screenshots.
              await removeCapture(staging);
              return raw;
            },
            catch: () =>
              captureFailure(
                "Could not read a bounded window capture. Check computer_permissions or reduce the window size.",
              ),
          }),
        );
        return yield* use(bytes, join(dir, "window.png"), result);
      }),
    (dir, exit) =>
      save && Exit.isSuccess(exit)
        ? Effect.void
        : Effect.tryPromise(() => removeCapture(dir)).pipe(
            Effect.catch(() => Effect.logWarning("Could not remove the temporary window capture.")),
          ),
  );
}

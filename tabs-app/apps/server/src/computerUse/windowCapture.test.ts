import { existsSync } from "node:fs";
import { link, readFile, readdir, rm, stat, truncate, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { expect, it, vi } from "vitest";
import { ComputerUseError } from "./ComputerUseError.ts";
import { saveWindowImage, withWindowCapture } from "./windowCapture.ts";
import { MAX_CAPTURE_BYTES } from "./windowImage.ts";

vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return { ...fs, writeFile: vi.fn(fs.writeFile) };
});

const capture = (path: string) =>
  Effect.promise(() => writeFile(path, "private unprocessed image"));
const processed = Buffer.from("reviewed crop");

it("removes raw pixels before processing and only retains an explicitly saved crop", async () => {
  const file = await Effect.runPromise(
    withWindowCapture(
      (path) =>
        Effect.gen(function* () {
          yield* capture(path);
          yield* capture(path + ".capture.png");
        }),
      (bytes, path) =>
        Effect.gen(function* () {
          expect(bytes.toString()).toBe("private unprocessed image");
          expect(yield* Effect.promise(() => readdir(dirname(path)))).toEqual([]);
          yield* saveWindowImage(path, processed.toString("base64"));
          return path;
        }),
      true,
    ),
  );
  try {
    expect(await readFile(file)).toEqual(processed);
    expect(await readdir(dirname(file))).toEqual(["window.png"]);
    if (process.platform !== "win32") expect((await stat(file)).mode & 0o777).toBe(0o600);
  } finally {
    await rm(dirname(file), { recursive: true, force: true });
  }
});

it("cleans up both failed native captures and failed saves", async () => {
  for (const failAt of ["capture", "save"]) {
    const paths: string[] = [];
    const error = new ComputerUseError({ code: "screenshot_failed", message: "blocked" });
    const result = await Effect.runPromiseExit(
      withWindowCapture(
        (path) =>
          Effect.gen(function* () {
            paths.push(path);
            yield* capture(path);
            if (failAt === "capture") return yield* error;
          }),
        (_bytes, path) =>
          Effect.gen(function* () {
            paths.push(path);
            yield* saveWindowImage(path, processed.toString("base64"));
            return yield* error;
          }),
        true,
      ),
    );
    expect(result._tag).toBe("Failure");
    expect(paths.map((path) => existsSync(dirname(path)))).not.toContain(true);
  }
});

it("refuses to replace an existing output and discards the whole failed request", async () => {
  const paths: string[] = [];
  const failure = await Effect.runPromise(
    withWindowCapture(
      capture,
      (_bytes, path) =>
        Effect.gen(function* () {
          paths.push(path);
          yield* Effect.promise(() => writeFile(path, "existing output"));
          return yield* saveWindowImage(path, processed.toString("base64"));
        }),
      true,
    ).pipe(Effect.flip),
  );
  expect(failure.code).toBe("screenshot_failed");
  expect(existsSync(dirname(paths[0]!))).toBe(false);
});

it("waits for an interrupted save to settle before deleting the private folder", async () => {
  const writing = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const paths: string[] = [];
  const fs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
  const write = vi.mocked(writeFile).mockImplementationOnce(async (path, bytes, options) => {
    writing.resolve();
    await finish.promise;
    await fs.writeFile(path, bytes, options);
  });
  const task = withWindowCapture(
    (path) => Effect.promise(() => fs.writeFile(path, "capture")),
    (_bytes, path) =>
      Effect.gen(function* () {
        paths.push(path);
        yield* saveWindowImage(path, processed.toString("base64"));
      }),
    true,
  );
  const fiber = Effect.runFork(task);
  try {
    await writing.promise;
    const interrupted = Effect.runPromise(Fiber.interrupt(fiber));
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(existsSync(dirname(paths[0]!))).toBe(true);
    finish.resolve();
    await interrupted;
    expect(existsSync(dirname(paths[0]!))).toBe(false);
  } finally {
    finish.resolve();
    await Effect.runPromise(Fiber.interrupt(fiber));
    write.mockReset();
  }
});

it("refuses empty, oversized or multiply linked captures before reading any pixels", async () => {
  for (const bad of ["empty", "oversized", "linked"]) {
    const use = vi.fn(() => Effect.void);
    const result = await Effect.runPromise(
      withWindowCapture(
        (path) =>
          Effect.promise(async () => {
            await writeFile(path, bad === "empty" ? "" : "bad");
            if (bad === "oversized") await truncate(path, MAX_CAPTURE_BYTES + 1);
            if (bad === "linked") await link(path, path + ".copy");
          }),
        use,
      ).pipe(Effect.flip),
    );
    expect(result.code).toBe("screenshot_failed");
    expect(use).not.toHaveBeenCalled();
  }
});

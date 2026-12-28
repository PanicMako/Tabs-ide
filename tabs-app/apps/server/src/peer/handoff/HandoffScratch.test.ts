import * as fs from "node:fs/promises";
import * as nodePath from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { describe, expect, it } from "@effect/vitest";

import * as HandoffScratch from "./HandoffScratch.ts";

describe("HandoffScratch", () => {
  it.effect(
    "packs and unpacks a scratch folder while excluding .env, node_modules, and .gitignore entries",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "tabs-scratch-" });
        const scratchRoot = nodePath.join(root, "scratch");
        const folder = nodePath.join(scratchRoot, "2026-12-26-demo");
        const outDir = nodePath.join(root, "out");
        const dest = nodePath.join(root, "dest");

        yield* fileSystem.makeDirectory(nodePath.join(folder, "src"), { recursive: true });
        yield* fileSystem.makeDirectory(nodePath.join(folder, "node_modules", "pkg"), {
          recursive: true,
        });
        yield* fileSystem.makeDirectory(outDir, { recursive: true });
        yield* fileSystem.makeDirectory(dest, { recursive: true });

        yield* fileSystem.writeFileString(nodePath.join(folder, ".gitignore"), "*.log\ndist/\n");
        yield* fileSystem.writeFileString(nodePath.join(folder, ".env"), "SECRET=1\n");
        yield* fileSystem.writeFileString(nodePath.join(folder, ".env.local"), "SECRET=2\n");
        yield* fileSystem.writeFileString(nodePath.join(folder, "debug.log"), "noise\n");
        yield* fileSystem.writeFileString(
          nodePath.join(folder, "node_modules", "pkg", "a.js"),
          "x",
        );
        yield* fileSystem.writeFileString(
          nodePath.join(folder, "src", "index.ts"),
          "export const hello = 'world';\n",
        );

        const packed = yield* HandoffScratch.pack(scratchRoot, folder, outDir);
        expect(packed.bundleBytes).toBeGreaterThan(0);

        yield* HandoffScratch.unpack(packed.bundlePath, dest);
        expect(yield* fileSystem.readFileString(nodePath.join(dest, "src", "index.ts"))).toBe(
          "export const hello = 'world';\n",
        );
        expect(yield* fileSystem.exists(nodePath.join(dest, ".env"))).toBe(false);
        expect(yield* fileSystem.exists(nodePath.join(dest, ".env.local"))).toBe(false);
        expect(yield* fileSystem.exists(nodePath.join(dest, "debug.log"))).toBe(false);
        expect(yield* fileSystem.exists(nodePath.join(dest, "node_modules"))).toBe(false);
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("refuses symlinks, .git folders, and compressed or tampered archives", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "tabs-scratch-sec-" });
      const scratchRoot = nodePath.join(root, "scratch");
      const folder = nodePath.join(scratchRoot, "unsafe");
      const outDir = nodePath.join(root, "out");
      yield* fileSystem.makeDirectory(folder, { recursive: true });
      yield* fileSystem.makeDirectory(outDir, { recursive: true });
      yield* fileSystem.writeFileString(nodePath.join(folder, "ok.txt"), "ok");
      yield* Effect.tryPromise(() =>
        fs.symlink(nodePath.join(folder, "ok.txt"), nodePath.join(folder, "link.txt")),
      );

      const symResult = yield* HandoffScratch.pack(scratchRoot, folder, outDir).pipe(Effect.result);
      expect(symResult._tag).toBe("Failure");

      yield* fileSystem.remove(nodePath.join(folder, "link.txt"));
      yield* fileSystem.makeDirectory(nodePath.join(folder, ".git"));
      const gitResult = yield* HandoffScratch.pack(scratchRoot, folder, outDir).pipe(Effect.result);
      expect(gitResult._tag).toBe("Failure");

      const bogusTar = nodePath.join(outDir, "bad.tar");
      yield* fileSystem.writeFile(bogusTar, new Uint8Array([0x1f, 0x8b, 0x08, 0x00]));
      const dest = nodePath.join(root, "dest");
      yield* fileSystem.makeDirectory(dest, { recursive: true });
      const unpackBad = yield* HandoffScratch.unpack(bogusTar, dest).pipe(Effect.result);
      expect(unpackBad._tag).toBe("Failure");
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

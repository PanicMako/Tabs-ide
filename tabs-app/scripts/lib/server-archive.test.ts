import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { archiveTarget, archiveTree } from "./server-archive.ts";

describe("server archive", () => {
  it.each([
    ["darwin", "arm64", "tar.gz", "tabs"],
    ["linux", "arm64", "tar.gz", "tabs"],
    ["linux", "x64", "tar.gz", "tabs"],
    ["win32", "arm64", "zip", "tabs.exe"],
    ["win32", "x64", "zip", "tabs.exe"],
  ] as const)("uses the installer naming for %s-%s", (platform, arch, extension, executable) => {
    const version = "2.10.0-preview.20261128.1";
    const stem = `tabs-server-${version}-${platform}-${arch}`;
    expect(archiveTarget(version, platform, arch)).toMatchObject({
      stem,
      file: `${stem}.${extension}`,
      executable,
    });
  });

  it("rejects unsupported targets and versions the release index cannot select", () => {
    expect(() => archiveTarget("2.10.0", "darwin", "x64")).toThrow("No server release archive");
    for (const version of ["latest", "../2.10.0", "2.10.0+meta", "2.10.0-01"]) {
      expect(() => archiveTarget(version, "linux", "x64")).toThrow(
        "Invalid server release version",
      );
    }
  });

  it("walks entries in stable order", async () => {
    const root = await mkdtemp(join(tmpdir(), "tabs-archive-test-"));
    try {
      await writeFile(join(root, "z-last"), "");
      await mkdir(join(root, "a-first"));
      await writeFile(join(root, "a-first", "nested"), "");
      expect(await Array.fromAsync(archiveTree(root))).toEqual([
        "a-first",
        "a-first/nested",
        "z-last",
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === "win32")(
    "rejects links that would escape an extracted archive",
    async () => {
      const root = await mkdtemp(join(tmpdir(), "tabs-archive-test-"));
      try {
        await writeFile(join(root, "data"), "");
        await symlink("data", join(root, "portable"));
        expect(await Array.fromAsync(archiveTree(root))).toEqual(["data", "portable"]);
        await symlink("../outside", join(root, "escape"));
        await expect(Array.fromAsync(archiveTree(root))).rejects.toThrow(
          "Non-portable archive symlink",
        );
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    },
  );
});

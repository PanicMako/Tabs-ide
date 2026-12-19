import { createHash, generateKeyPairSync, verify } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { assert, describe, it } from "@effect/vitest";
import { onTestFinished } from "vitest";
import { parseMacUpdateManifest } from "./merge-mac-update-manifests.ts";
import { readReleaseNotes } from "./verify-desktop-update-metadata.ts";

describe("create-mac-preview-update-manifest", () => {
  it.each([true, false])("signs final ZIPs and keeps the beta feed in sync (beta %s)", (beta) => {
    const directory = mkdtempSync(join(tmpdir(), "tabs-mac-update-manifest-"));
    onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
    const betaPath = join(directory, "beta-mac.yml");
    // Merging matrix artifacts can leave either architecture's pre-signing file.
    if (beta)
      writeFileSync(
        betaPath,
        "version: 1.4.0\nfiles:\n  - url: Tabs-1.4.0-x64.zip\n    sha512: old\n    size: 1\nreleaseDate: '2026-12-19T00:00:00Z'\n",
      );
    writeFileSync(join(directory, "Tabs-1.4.0-arm64.zip"), "arm64 update");
    writeFileSync(join(directory, "Tabs-1.4.0-x64.zip"), "x64 update");
    const releaseNotesPath = join(directory, "v1.4.0.md");
    writeFileSync(releaseNotesPath, "## What changed\n\n- Faster startup\n");

    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const scriptPath = fileURLToPath(
      new URL("./create-mac-preview-update-manifest.ts", import.meta.url),
    );
    const result = spawnSync(
      process.execPath,
      [
        "--experimental-strip-types",
        scriptPath,
        directory,
        "1.4.0",
        "PanicMako/Tabs-ide",
        releaseNotesPath,
      ],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          TABS_MAC_UPDATE_PRIVATE_KEY: privateKey
            .export({ format: "pem", type: "pkcs8" })
            .toString(),
        },
      },
    );
    assert.equal(result.status, 0, result.stderr);

    const manifestBytes = readFileSync(join(directory, "tabs-mac-preview-update.json"));
    const signature = Buffer.from(
      readFileSync(join(directory, "tabs-mac-preview-update.json.sig"), "utf8").trim(),
      "base64",
    );
    const manifest = JSON.parse(manifestBytes.toString("utf8")) as {
      releaseNotes?: string;
      assets: Record<"arm64" | "x64", { name: string; sha512: string; size: number }>;
    };

    assert.equal(manifest.releaseNotes, "## What changed\n\n- Faster startup");
    assert.equal(verify(null, manifestBytes, publicKey, signature), true);
    const files = (["arm64", "x64"] as const).map((arch) => {
      const name = `Tabs-1.4.0-${arch}.zip`;
      const bytes = readFileSync(join(directory, name));
      const sha512 = createHash("sha512").update(bytes).digest("base64");
      assert.deepEqual(manifest.assets[arch], { name, size: bytes.length, sha512 });
      return { url: name, sha512, size: bytes.length };
    });
    assert.equal(existsSync(betaPath), beta);
    if (beta) {
      const raw = readFileSync(betaPath, "utf8");
      const update = parseMacUpdateManifest(raw, betaPath);
      assert.equal(update.version, "1.4.0");
      assert.deepEqual(update.files, files);
      assert.equal(readReleaseNotes(raw), manifest.releaseNotes);
      assert.ok(raw.includes(`\nsha512: '${manifest.assets.x64.sha512}'`));
      assert.ok(raw.includes(`\npath: '${manifest.assets.x64.name}'`));
    }
  });
});

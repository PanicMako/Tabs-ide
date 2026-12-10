import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { codeOssCopilotPaths, verifyCodeOssCopilot } from "./verify-code-oss-copilot.ts";

const roots: string[] = [];

function fixture(paths: readonly string[]): string {
  const root = mkdtempSync(join(tmpdir(), "tabs-copilot-runtime-"));
  roots.push(root);
  for (const path of paths) {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, "bundled");
  }
  return root;
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("packaged Code-OSS Copilot", () => {
  it("requires the platform runtime alongside the compiled Copilot extension", () => {
    const runtime = "node_modules/@microsoft/copilot-sdk-win32-x64/prebuilds/win32-x64";
    const files = codeOssCopilotPaths("win", "x64");
    expect(files).toContain("extensions/copilot/dist/extension.js");
    expect(files).toContain(`${runtime}/copilot-runtime.exe`);
    expect(files).toContain(`${runtime}/runtime.node`);

    const root = fixture(files);
    expect(() => verifyCodeOssCopilot(root, "win", "x64")).not.toThrow();
    writeFileSync(join(root, runtime, "runtime.node"), "");
    expect(() => verifyCodeOssCopilot(root, "win", "x64")).toThrow(`${runtime}/runtime.node`);
  });

  it("rejects a runtime from the build host when the artifact targets another architecture", () => {
    const root = fixture(codeOssCopilotPaths("mac", "arm64"));
    expect(() => verifyCodeOssCopilot(root, "mac", "x64")).toThrow("copilot-sdk-darwin-x64");
    expect(() => verifyCodeOssCopilot(root, "mac", "universal")).toThrow("copilot-sdk-darwin-x64");
  });
});

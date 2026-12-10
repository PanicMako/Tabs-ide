import { statSync } from "node:fs";
import { join, posix } from "node:path";
import type { DesktopBuildArch, DesktopBuildPlatform } from "./lib/native-dependency-target.ts";

const sdkPlatforms = { mac: "darwin", linux: "linux", win: "win32" } as const;

export function codeOssCopilotPaths(
  platform: DesktopBuildPlatform,
  arch: DesktopBuildArch,
): readonly string[] {
  const arches = arch === "universal" ? ["arm64", "x64"] : [arch];
  const executable = platform === "win" ? "copilot-runtime.exe" : "copilot-runtime";
  return [
    "extensions/copilot/package.json",
    "extensions/copilot/dist/extension.js",
    "extensions/copilot/node_modules/@vscode/copilot-typescript-server-plugin/package.json",
    "extensions/copilot/node_modules/@vscode/copilot-typescript-server-plugin/dist/main.js",
    "node_modules/@microsoft/copilot-sdk/package.json",
    "node_modules/@microsoft/copilot-sdk/dist/index.js",
    "node_modules/@microsoft/copilot-sdk/dist/cjs/index.js",
    ...arches.flatMap((targetArch) => {
      const platformArch = `${sdkPlatforms[platform]}-${targetArch}`;
      const packageRoot = `node_modules/@microsoft/copilot-sdk-${platformArch}`;
      const prebuilds = posix.join(packageRoot, "prebuilds", platformArch);
      return [
        posix.join(packageRoot, "package.json"),
        posix.join(packageRoot, "copilot-sdk/index.js"),
        posix.join(prebuilds, executable),
        posix.join(prebuilds, "runtime.node"),
      ];
    }),
  ];
}

export function verifyCodeOssCopilot(
  runtimeRoot: string,
  platform: DesktopBuildPlatform,
  arch: DesktopBuildArch,
): void {
  const missing = codeOssCopilotPaths(platform, arch).filter((file) => {
    const stat = statSync(join(runtimeRoot, file), { throwIfNoEntry: false });
    return !stat?.isFile() || stat.size === 0;
  });
  if (missing.length > 0) {
    throw new Error(`The packaged Code-OSS Copilot runtime is incomplete: ${missing.join(", ")}`);
  }
}

if (import.meta.main) {
  const [root, platform, arch] = process.argv.slice(2);
  if (
    !root ||
    (platform !== "mac" && platform !== "linux" && platform !== "win") ||
    (arch !== "arm64" && arch !== "x64" && (platform !== "mac" || arch !== "universal"))
  ) {
    throw new Error("Usage: verify-code-oss-copilot.ts <runtime-root> <mac|linux|win> <arch>");
  }
  verifyCodeOssCopilot(root, platform, arch);
}

import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import type { DesktopBuildArch, DesktopBuildPlatform } from "./native-dependency-target.ts";

/**
 * Directories that can hold `@vscode/vsce-sign` in a Code-OSS source checkout.
 * Before 1.148 it was a direct dependency of `build/`, so pnpm linked it at
 * `build/node_modules/@vscode`. Since 1.148 it is only a dependency of
 * `@vscode/vsce`, and the isolated linker links it in pnpm's hidden hoist
 * directory, `build/node_modules/.pnpm/node_modules/@vscode`.
 */
export function vsceSignScopeCandidates(sourceRoot: string): string[] {
  const buildModules = path.join(sourceRoot, "build", "node_modules");
  return [
    path.join(buildModules, "@vscode"),
    path.join(buildModules, ".pnpm", "node_modules", "@vscode"),
  ];
}

/** The `@vscode` scope directory that holds the verifier, or undefined. */
export function findVsceSignScope(sourceRoot: string): string | undefined {
  return vsceSignScopeCandidates(sourceRoot).find((scope) =>
    fs.existsSync(path.join(scope, "vsce-sign", "src", "main.js")),
  );
}

export function vsceSignBinary(platform: DesktopBuildPlatform): string {
  return platform === "win" ? "vsce-sign.exe" : "vsce-sign";
}

/** Reproduce the verifier's skipped postinstall for the installer target. */
export function copyVsceSignModules(
  sourceRoot: string,
  runtimeRoot: string,
  platform: DesktopBuildPlatform,
  arch: DesktopBuildArch,
): string[] {
  const scope = findVsceSignScope(sourceRoot);
  if (!scope) {
    throw new Error(
      `@vscode/vsce-sign is missing from ${sourceRoot}/build/node_modules. ` +
        "Run `pnpm --dir build install` in tabs-code-oss.",
    );
  }
  const target = { mac: "darwin", linux: "linux", win: "win32" }[platform];
  const binary = vsceSignBinary(platform);
  const arches = arch === "universal" ? ["arm64", "x64"] : [arch];
  const packages = arches.map((cpu) => {
    const name = `vsce-sign-${target}-${cpu}`;
    const directory = vsceSignScopeCandidates(sourceRoot)
      .map((candidate) => path.join(candidate, name))
      .find((dir) => {
        const stat = fs.statSync(path.join(dir, "bin", binary), { throwIfNoEntry: false });
        return stat?.isFile() && stat.size > 0;
      });
    if (!directory) {
      throw new Error(`Missing @vscode/${name}/bin/${binary} in the Code-OSS build dependencies.`);
    }
    return { name, directory };
  });

  const destination = path.join(runtimeRoot, "node_modules", "@vscode");
  const wrapper = path.join(destination, "vsce-sign");
  const source = path.join(scope, "vsce-sign");
  // A developer's build may already contain the host's postinstall output.
  fs.cpSync(source, wrapper, {
    recursive: true,
    dereference: true,
    filter: (entry) => entry !== path.join(source, "bin"),
  });
  const inputs = packages.map(({ name, directory }) => {
    fs.cpSync(directory, path.join(destination, name), { recursive: true, dereference: true });
    return path.join(destination, name, "bin", binary);
  });
  const executable = path.join(wrapper, "bin", binary);
  fs.mkdirSync(path.dirname(executable), { recursive: true });
  if (arch === "universal") {
    execFileSync("lipo", ["-create", ...inputs, "-output", executable]);
  } else {
    fs.copyFileSync(inputs[0]!, executable);
  }
  if (platform !== "win") fs.chmodSync(executable, 0o755);
  return ["@vscode/vsce-sign", ...packages.map(({ name }) => `@vscode/${name}`)];
}

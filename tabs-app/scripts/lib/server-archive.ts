import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readdir, readlink, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";

import {
  cliArchiveFileName,
  cliArchivePlatformKey,
  cliArchiveTarCommand,
} from "@tabs/shared/cliRelease";

import { isExactServiceVersion } from "../../apps/server/src/cloud/serviceProtocol.ts";

export const run = promisify(execFile);

export function archiveTarget(
  version: string,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
) {
  // The release index accepts exact versions without SemVer build metadata.
  if (!isExactServiceVersion(version) || version.includes("+")) {
    throw new Error(`Invalid server release version: ${version}`);
  }
  const key = cliArchivePlatformKey(platform, arch);
  if (!key) throw new Error(`No server release archive for ${platform}-${arch}.`);
  const file = cliArchiveFileName(version, key);
  return {
    key,
    file,
    stem: file.replace(/\.(?:tar\.gz|zip)$/, ""),
    executable: platform === "win32" ? "tabs.exe" : "tabs",
    monitor: platform === "win32" ? "t3-resource-monitor.exe" : "t3-resource-monitor",
    tar:
      platform === "linux"
        ? "bsdtar"
        : platform === "darwin"
          ? "/usr/bin/tar"
          : cliArchiveTarCommand(platform, process.env),
  };
}

export async function sha256(file: string) {
  const digest = createHash("sha256");
  for await (const bytes of createReadStream(file)) digest.update(bytes);
  return digest.digest("hex");
}

export async function requireFile(file: string) {
  if (!(await lstat(file).catch(() => undefined))?.isFile()) {
    throw new Error(`Missing regular file: ${file}`);
  }
}

function within(root: string, file: string) {
  const path = relative(root, file);
  return path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

export async function* archiveTree(root: string, path = ""): AsyncGenerator<string> {
  const absolute = join(root, path);
  const info = await lstat(absolute);
  if (info.isSymbolicLink()) {
    const target = await readlink(absolute);
    if (
      isAbsolute(target) ||
      !within(root, resolve(absolute, "..", target)) ||
      !within(await realpath(root), await realpath(absolute))
    ) {
      throw new Error(`Non-portable archive symlink: ${path} -> ${target}`);
    }
  } else if (!info.isFile() && !info.isDirectory()) {
    throw new Error(`Unsupported archive entry: ${path}`);
  }
  if (path) yield path;
  if (info.isDirectory()) {
    for (const child of (await readdir(absolute)).sort()) {
      yield* archiveTree(root, path ? `${path}/${child}` : child);
    }
  }
}

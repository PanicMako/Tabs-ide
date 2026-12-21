// Adapted from T3 Code. Copyright (c) 2026 T3 Tools Inc. MIT license.
import type { ResolvedProviderInstanceEnvironment } from "@tabs/contracts";
import { HostProcessHomeDirectory, HostProcessPlatform } from "@tabs/shared/hostProcess";
import { vendorCliInstallDirectories } from "@tabs/shared/vendorCliInstall";
import * as Effect from "effect/Effect";
import { stripAppImageRuntimeEnv } from "./appImageRuntimeEnv.ts";

export function mergeProviderInstanceEnvironment(
  environment: ResolvedProviderInstanceEnvironment | undefined,
  baseEnv: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  // Scrub only inherited values. A provider can choose its own loader paths.
  const host = stripAppImageRuntimeEnv(baseEnv);
  if (!environment || environment.length === 0) {
    return host;
  }

  const next: NodeJS.ProcessEnv = { ...host };
  for (const variable of environment) {
    const key = process.platform === "win32" ? variable.name.toUpperCase() : variable.name;
    if (process.platform === "win32") {
      for (const existing of Object.keys(next)) {
        if (existing.toUpperCase() === key) delete next[existing];
      }
    }
    next[key] = variable.value;
  }
  return next;
}

/** Keep the user's existing binaries first, including custom PATHs and Windows Path keys. */
export const withVendorCliInstallPath = Effect.fnUntraced(function* (
  env: NodeJS.ProcessEnv,
  installEnv: NodeJS.ProcessEnv = env,
) {
  const platform = yield* HostProcessPlatform;
  const windows = platform === "win32";
  const key = windows ? Object.keys(env).findLast((key) => key.toUpperCase() === "PATH") : "PATH";
  const current = key && env[key];
  // A missing or explicitly disabled search path must not start resolving commands.
  if (!key || !current) return env;
  const delimiter = windows ? ";" : ":";
  const normalize = (entry: string) => {
    const path = entry.replace(/[\\/]+$/u, "");
    return windows ? path.toLowerCase().replaceAll("/", "\\") : path;
  };
  const present = new Set(current.split(delimiter).map(normalize));
  const missing = vendorCliInstallDirectories({
    platform,
    home: yield* HostProcessHomeDirectory,
    env: installEnv,
  }).filter((directory) => !directory.includes(delimiter) && !present.has(normalize(directory)));
  if (missing.length === 0) return env;
  return { ...env, [key]: [current, ...missing].join(delimiter) };
});

/** Only the drivers that support vendor setup should search the additional directories. */
export const vendorProviderEnvironment = (
  environment: ResolvedProviderInstanceEnvironment | undefined,
  baseEnv: NodeJS.ProcessEnv = process.env,
) => withVendorCliInstallPath(mergeProviderInstanceEnvironment(environment, baseEnv));

import type { ResolvedProviderInstanceEnvironment } from "@tabs/contracts";

export function mergeProviderInstanceEnvironment(
  environment: ResolvedProviderInstanceEnvironment | undefined,
  baseEnv: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  if (!environment || environment.length === 0) {
    return baseEnv;
  }

  const next: NodeJS.ProcessEnv = { ...baseEnv };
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

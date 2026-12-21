import { createHash } from "node:crypto";
import type { ProviderMaintenanceCapabilities } from "./providerMaintenance.ts";

/** Never forward executable paths, home directories or environment data as the ID. */
export function installationTargetKey(
  capabilities: ProviderMaintenanceCapabilities,
): string | null {
  const { provider, commandPath, update } = capabilities;
  if (!update) return null;
  // The same CLI can appear via multiple accounts. A native updater can instead
  // act on a home directory independent of its launcher, as Codex does.
  const target = [
    provider,
    commandPath,
    update.lockKey,
    update.executable,
    update.args,
    update.env?.CODEX_HOME,
    update.env?.GROK_HOME,
  ];
  return createHash("sha256").update(JSON.stringify(target)).digest("hex");
}

export function installationAdvisory(capabilities: ProviderMaintenanceCapabilities) {
  const installationId = capabilities.commandPath && installationTargetKey(capabilities);
  return installationId ? { installationId } : {};
}

/** Installers must not inherit account credentials, app runtime settings or shell hooks. */
export function installerEnvironment(
  ...sources: ReadonlyArray<NodeJS.ProcessEnv | undefined>
): Record<string, string> {
  const allow =
    /^(?:HOME|USER|LOGNAME|USERPROFILE|HOMEDRIVE|HOMEPATH|SYSTEMROOT|WINDIR|COMSPEC|PROGRAMFILES(?:\(X86\))?|LOCALAPPDATA|APPDATA|XDG_(?:CONFIG|DATA|CACHE)_HOME|PATH|PATHEXT|TMP|TEMP|TMPDIR|LANG|LC_ALL|SHELL|CODEX_HOME|GROK_HOME|BUN_INSTALL|PNPM_HOME|VOLTA_HOME|HOMEBREW_PREFIX|SSL_CERT_FILE|SSL_CERT_DIR|NODE_EXTRA_CA_CERTS|HTTPS?_PROXY|ALL_PROXY|NO_PROXY)$/i;
  const env: Record<string, string> = {};
  for (const source of sources) {
    for (const [key, value] of Object.entries(source ?? {})) {
      if (value !== undefined && allow.test(key)) env[key] = value;
    }
  }
  return env;
}

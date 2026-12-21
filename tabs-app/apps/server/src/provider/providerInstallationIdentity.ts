import { createHash } from "node:crypto";
import type { ProviderMaintenanceCapabilities } from "./providerMaintenance.ts";

/** Never forward executable paths, home directories or environment data as the ID. */
export function installationTargetKey(
  capabilities: ProviderMaintenanceCapabilities,
): string | null {
  const { provider, commandPath, update } = capabilities;
  if (capabilities.managedRuntime) {
    // Version directories rotate during activation. Key the owner by its stable private root.
    return !commandPath || update
      ? null
      : createHash("sha256")
          .update(JSON.stringify(["managed", provider, commandPath]))
          .digest("hex");
  }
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

/**
 * An update can rotate a symlink within the same vendor installation. Allow only
 * the version segment to change, and only after the command finished. Before
 * launch the reviewed location, executable and arguments must all match exactly.
 */
export function sameActivatedInstallation(
  before: ProviderMaintenanceCapabilities,
  after: ProviderMaintenanceCapabilities,
): boolean {
  const key = installationTargetKey(before);
  if (!key) return false;
  if (key === installationTargetKey(after)) return true;
  const path = before.commandPath?.replaceAll("\\", "/");
  const next = after.commandPath?.replaceAll("\\", "/");
  if (!before.update || !after.update || !path || !next) return false;
  const pattern =
    before.update.lockKey === "homebrew"
      ? /^(.*\/(?:Cellar|Caskroom)\/[^/]+\/)\d[^/]*(\/.*)$/
      : before.provider === "claudeAgent" && before.update.lockKey === "claudeAgent-native"
        ? /^(.*\/\.local\/share\/claude\/versions\/)\d+\.\d+\.\d+(\.exe)?$/
        : null;
  const oldPath = pattern?.exec(path);
  const newPath = pattern?.exec(next);
  return (
    !!oldPath &&
    !!newPath &&
    oldPath[1] === newPath[1] &&
    oldPath[2] === newPath[2] &&
    key === installationTargetKey({ ...after, commandPath: before.commandPath! })
  );
}

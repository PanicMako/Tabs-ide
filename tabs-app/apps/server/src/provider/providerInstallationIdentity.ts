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
    // A bare package manager is selected by the version of PATH used for
    // execution. Bind that lookup to the same review as the package owner.
    ...(update.executable.includes("/") || update.executable.includes("\\")
      ? []
      : [update.env?.PATH, update.env?.PATHEXT]),
    update.env?.CODEX_HOME,
    update.env?.GROK_HOME,
    update.env?.CLAUDE_CONFIG_DIR,
    update.env?.MUSE_CHANNEL,
    capabilities.releaseChannel,
    update.env?.HOME,
    update.env?.USERPROFILE,
    update.env?.XDG_DATA_HOME,
    update.env?.XDG_CONFIG_HOME,
    update.env?.XDG_CACHE_HOME,
    update.env?.HOMEBREW_PREFIX,
    update.env?.HOMEBREW_NO_AUTO_UPDATE,
    update.env?.BUN_INSTALL,
    update.env?.PNPM_HOME,
    update.env?.VOLTA_HOME,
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
      if (value === undefined || !allow.test(key)) continue;
      // Windows launch environments can spell the same variable as Path or PATH.
      if (key.toUpperCase() === "PATH") env.PATH = value;
      else env[key] = value;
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
        ? /^(.*\/claude\/versions\/)\d+\.\d+\.\d+(\.exe)?$/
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

/** Keep the tool lookup and install on the same PATH. Only carry installer
 * locations from the account environment. Other keys must be driver-owned. */
export function withInstallerPath(
  capabilities: ProviderMaintenanceCapabilities,
  source: NodeJS.ProcessEnv | undefined,
): ProviderMaintenanceCapabilities {
  const { update } = capabilities;
  if (!update || !source) return capabilities;
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(source)) {
    if (!value) continue;
    const key = name.toUpperCase();
    if (key === "PATH" || key === "PATHEXT") env[key] = value;
    if (
      (key === "BUN_INSTALL" && update.lockKey === "bun-global") ||
      (key === "VOLTA_HOME" && update.lockKey === "volta") ||
      (key === "PNPM_HOME" && update.lockKey === "pnpm-global") ||
      (["HOME", "USERPROFILE", "XDG_DATA_HOME"].includes(key) &&
        (capabilities.provider === "muse" ||
          capabilities.provider === "fx" ||
          ["bun-global", "pnpm-global", "volta", "vite-plus-global", "yarn-global"].includes(
            update.lockKey,
          )))
    )
      env[key] = value;
  }
  return Object.keys(env).length
    ? { ...capabilities, update: { ...update, env: { ...env, ...update.env } } }
    : capabilities;
}

/** Only the selected native updater receives the launch flags chosen by its driver. */
export function providerUpdateEnvironment(
  host: NodeJS.ProcessEnv,
  update: NodeJS.ProcessEnv | undefined,
  lockKey: string | undefined,
) {
  const env = installerEnvironment(host, update);
  if (lockKey === "homebrew" && update?.HOMEBREW_NO_AUTO_UPDATE === "1") {
    env.HOMEBREW_NO_AUTO_UPDATE = "1";
  }
  if (lockKey === "claudeAgent-native" && update?.CLAUDE_CONFIG_DIR) {
    env.CLAUDE_CONFIG_DIR = update.CLAUDE_CONFIG_DIR;
  }
  if (lockKey?.startsWith("muse:") && update) {
    if (update.MUSE_CHANNEL === "muse-stable" || update.MUSE_CHANNEL === "muse-canary") {
      env.MUSE_CHANNEL = update.MUSE_CHANNEL;
    }
    if (update.MUSE_SYNC_UPDATE === "1") env.MUSE_SYNC_UPDATE = "1";
    if (update.MUSE_NO_AUTO_UPDATE === "0") env.MUSE_NO_AUTO_UPDATE = "0";
    if (update.MUSE_UPDATE_INTERVAL_SECONDS === "0") env.MUSE_UPDATE_INTERVAL_SECONDS = "0";
  }
  return env;
}

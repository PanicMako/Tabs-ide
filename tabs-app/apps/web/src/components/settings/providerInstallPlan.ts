import type {
  ProviderInstallStartInput,
  ProviderInstallState,
  ServerConfig,
  ServerProvider,
} from "@tabs/contracts";
import {
  vendorCliInstallCommand,
  type VendorCliInstallDriver,
} from "@tabs/shared/vendorCliInstall";
import { editableAccount } from "./providerAccountEdit";

const installers = {
  codex: { name: "Codex", publisher: "OpenAI", binary: "codex" },
  claudeAgent: { name: "Claude Code", publisher: "Anthropic", binary: "claude" },
  antigravity: { name: "Antigravity", publisher: "Google", binary: "" },
} as const;

export function vendorDriver(driver: string): driver is VendorCliInstallDriver {
  return Object.hasOwn(installers, driver);
}

export const installing = (state: ProviderInstallState | null) =>
  state?.phase === "downloading" || state?.phase === "extracting" || state?.phase === "verifying";

/** The command is display-only. Only the machine can select and run an installer. */
export function providerInstallPlan(
  config: ServerConfig,
  selected: Pick<ServerProvider, "instanceId" | "driver">,
) {
  const { driver, instanceId } = selected;
  const kind: string = driver;
  if (!config.canManageProviders || !vendorDriver(kind)) return null;
  const allowed = config.managedPolicy?.limits?.providers?.allowedDrivers;
  const provider = config.providers.find((p) => p.instanceId === instanceId && p.driver === driver);
  if (!provider || (allowed && !allowed.includes(driver))) return null;
  const { name, publisher, binary } = installers[kind];
  const { environment } = config;
  const os = environment.platform.os;
  const account = editableAccount(config, instanceId, driver);
  const path = account?.config.binaryPath;
  const custom = typeof path === "string" && !!path.trim() && path.trim() !== binary;
  const privatePath = account?.instance.environment?.some(
    (v) =>
      /^(?:HOME|USERPROFILE|LOCALAPPDATA|PATH)$/i.test(v.name) &&
      (v.sensitive || v.valueRedacted || typeof v.value !== "string" || !v.value.trim()),
  );
  const managed = driver === "codex" && account?.config.setupMode === "managed";
  const supported = !!environment.capabilities.vendorCliInstall && !!account && os !== "unknown";
  const installer: ProviderInstallStartInput["installer"] = managed
    ? "managed"
    : driver === "antigravity"
      ? "vendorWithFallback"
      : "vendor";
  const request: ProviderInstallStartInput | null =
    !provider.installed && supported && !custom && (managed || !privatePath)
      ? { instanceId, installer, accountVersion: account.version }
      : null;
  const command = managed || custom || os === "unknown" ? null : vendorCliInstallCommand(kind, os);
  const reason = provider.installed
    ? `${name} is already installed on this machine.`
    : custom
      ? "This account uses a custom executable. Install it there or clear the binary path in account settings."
      : privatePath && !managed
        ? "This account has a private or empty installation path. Install the CLI manually."
        : !supported
          ? "Install the CLI in a terminal on this machine, then refresh providers."
          : null;
  return {
    driver,
    name,
    publisher,
    command,
    request,
    reason,
    managed,
    account: account?.instance.displayName ?? provider.displayName ?? name,
    machine: environment.label,
    os,
  };
}

export type InstallPlan = NonNullable<ReturnType<typeof providerInstallPlan>>;

export function sameInstallPlan(left: InstallPlan, right: InstallPlan | null) {
  return (
    !!left.request &&
    !!right?.request &&
    left.request.accountVersion === right.request.accountVersion &&
    left.request.instanceId === right.request.instanceId &&
    left.request.installer === right.request.installer &&
    left.driver === right.driver &&
    left.os === right.os &&
    left.command === right.command
  );
}

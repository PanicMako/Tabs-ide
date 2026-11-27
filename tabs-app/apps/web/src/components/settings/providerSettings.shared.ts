import type { ManagedPolicySummary, ProviderDriverKind } from "@tabs/contracts";

export const PROVIDER_SETTINGS_KEYS = [
  "codex",
  "claudeAgent",
  "cursor",
  "copilot",
  "grok",
  "kiro",
  "fx",
  "opencode",
  "kilo",
  "droid",
  "antigravity",
  "openrouter",
  "pi",
  "muse",
] as const;

export type ProviderSettingsKey = (typeof PROVIDER_SETTINGS_KEYS)[number];

export function managedProviderFields(
  policy: ManagedPolicySummary | undefined,
  driver: string,
): readonly string[] {
  return policy?.limits?.providers?.lockedInstanceFields?.[driver as ProviderDriverKind] ?? [];
}

const fieldLabels: Readonly<Record<string, string>> = {
  "config.binaryPath": "Binary path",
  "config.launchArgs": "Launch arguments",
  "config.homePath": "Configuration directory",
  "config.shadowHomePath": "Account folder",
  "config.setupMode": "Setup mode",
  "config.serverUrl": "Server URL",
  "config.commandPath": "Command",
  "config.commandArgs": "Command arguments",
  "config.deepseekBinaryPath": "DeepSeek executable",
  environment: "Environment variables",
};

export function managedProviderFieldLabels(fields: readonly string[]) {
  return fields
    .map((field) => fieldLabels[field] ?? field.replace(/^environment\./, ""))
    .join(", ");
}

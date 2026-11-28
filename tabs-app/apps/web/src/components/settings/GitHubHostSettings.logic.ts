import {
  normalizeSourceControlHost,
  type GitHubAccount,
  type NativeApi,
  type ServerSettings,
  type ServerSettingsPatch,
} from "@tabs/contracts";

import {
  prepareSourceControlTokenForEnvironment,
  readPinnedSourceControlConfig,
} from "./sourceControlEnvironmentSettings";

export const DEFAULT_GITHUB_HOST = "github.com";
type GitHubHostSettings = ServerSettings["sourceControlHosts"]["github"];
type GitHubHostPatch = NonNullable<
  NonNullable<ServerSettingsPatch["sourceControlHosts"]>["github"]
>;

export interface GitHubHostAccountOption {
  readonly key: string;
  readonly login: string;
  readonly active: boolean;
}

export interface GitHubHostAccountGroup {
  readonly host: string;
  readonly activeAccount: string | null;
  readonly accounts: ReadonlyArray<GitHubHostAccountOption>;
}

export function isValidGitHubHost(host: string): boolean {
  const normalized = normalizeSourceControlHost(host);
  return normalized !== null && normalized.includes(".") && !normalized.includes(":");
}

export function readGitHubHostSettings(settings: ServerSettings): GitHubHostSettings {
  const github = settings.sourceControlHosts?.github;
  return { hosts: github?.hosts ?? {}, tokens: github?.tokens ?? {} };
}

export function groupGitHubHostAccounts(
  accounts: ReadonlyArray<GitHubAccount>,
): ReadonlyMap<string, GitHubHostAccountGroup> {
  const grouped = new Map<string, GitHubHostAccountOption[]>();
  for (const account of accounts) {
    const host = normalizeSourceControlHost(account.host);
    if (!host) continue;
    const key = account.authLogin ?? account.login;
    if (!key) continue;
    const list = grouped.get(host) ?? [];
    if (!list.some((existing) => existing.key === key)) {
      list.push({
        key,
        login: account.login,
        active: account.active,
      });
    }
    grouped.set(host, list);
  }

  const result = new Map<string, GitHubHostAccountGroup>();
  for (const [host, list] of grouped) {
    const activeEntry = list.find((entry) => entry.active) ?? list[0] ?? null;
    result.set(host, {
      host,
      activeAccount: activeEntry?.login ?? null,
      accounts: list,
    });
  }
  return result;
}

export function findPinnedGitHubAccount(
  group: GitHubHostAccountGroup | undefined,
  pinnedAccount: string | undefined,
): GitHubHostAccountOption | null {
  if (!group || !pinnedAccount) return null;
  return (
    group.accounts.find((entry) => entry.key === pinnedAccount || entry.login === pinnedAccount) ??
    null
  );
}

export function resolveGitHubHosts(input: {
  readonly hosts: GitHubHostSettings["hosts"];
  readonly tokens: GitHubHostSettings["tokens"];
  readonly accounts: ReadonlyArray<GitHubAccount>;
}): ReadonlyArray<string> {
  const ordered: string[] = [DEFAULT_GITHUB_HOST];
  const seen = new Set<string>(ordered);
  const add = (rawHost: string) => {
    const host = normalizeSourceControlHost(rawHost);
    if (!host || seen.has(host)) return;
    seen.add(host);
    ordered.push(host);
  };
  for (const account of input.accounts) add(account.host);
  for (const host of Object.keys(input.hosts)) add(host);
  for (const host of Object.keys(input.tokens)) add(host);
  return ordered;
}

type SettingsApi = Pick<NativeApi["server"], "getConfig" | "updateSettings">;

export type GitHubHostChange =
  | {
      readonly kind: "host";
      readonly host: string;
      readonly enabled?: boolean;
      readonly account?: string | null;
    }
  | {
      readonly kind: "token";
      readonly host: string;
      readonly draft: string;
    };

type SaveGitHubHostSettingsResult =
  | { readonly ok: true; readonly sourceControlHosts: ServerSettings["sourceControlHosts"] }
  | {
      readonly ok: false;
      readonly reason:
        | "invalid-host"
        | "connection-changed"
        | "missing-secret-provider"
        | "settings-unavailable";
    };

export async function saveGitHubHostSettings(input: {
  readonly api: SettingsApi;
  readonly environmentId: string;
  readonly isCurrentConnection: () => boolean;
  readonly change: GitHubHostChange;
}): Promise<SaveGitHubHostSettingsResult> {
  const { api, change, environmentId, isCurrentConnection } = input;
  const host = normalizeSourceControlHost(change.host);
  if (host === null || !isValidGitHubHost(host)) return { ok: false, reason: "invalid-host" };

  const owner = await readPinnedSourceControlConfig(api, environmentId, isCurrentConnection);
  if (owner === null) return { ok: false, reason: "connection-changed" };

  let github: GitHubHostPatch;
  if (change.kind === "host") {
    const { enabled, account } = change;
    github = {
      hosts: {
        [host]: {
          ...(enabled === undefined ? {} : { enabled }),
          ...(account === undefined ? {} : { account }),
        },
      },
    };
  } else {
    const token = prepareSourceControlTokenForEnvironment(
      change.draft,
      owner.settings.secretProviders,
    );
    if (token === null) return { ok: false, reason: "missing-secret-provider" };
    github = { tokens: { [host]: token || null } };
  }

  const saved = await api.updateSettings({ sourceControlHosts: { github } });
  if (!isCurrentConnection()) return { ok: false, reason: "connection-changed" };
  const persisted = readGitHubHostSettings(saved);
  const hostChoice = persisted.hosts[host];
  const matches =
    change.kind === "token"
      ? Boolean(persisted.tokens[host]) === Boolean(change.draft.trim())
      : (change.enabled === undefined || (hostChoice?.enabled ?? true) === change.enabled) &&
        (change.account === undefined || (hostChoice?.account ?? null) === change.account);
  return saved.sourceControlHosts !== undefined && matches
    ? { ok: true, sourceControlHosts: saved.sourceControlHosts }
    : { ok: false, reason: "settings-unavailable" };
}

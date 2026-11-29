import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@tabs/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import {
  applyRemoteSettingsFields,
  connectedEnvironmentApi,
  remoteEnvironmentConfigsAtom,
} from "~/connection/environmentApiRegistry";
import { useT } from "~/i18n/I18nProvider";
import { gitEnvironmentQueryOptions } from "~/lib/gitReactQuery";
import { ensureNativeApi } from "~/nativeApi";
import { patchServerSettings, useServerConfig } from "~/state/settings";

import { Button } from "../ui/button";
import { Details, Summary } from "../ui/disclosure";
import { Input } from "../ui/input";
import { SimpleSelect, type SimpleSelectOption } from "../ui/simple-select";
import { Switch } from "../ui/switch";
import {
  DEFAULT_GITHUB_HOST,
  findPinnedGitHubAccount,
  groupGitHubHostAccounts,
  isValidGitHubHost,
  readGitHubHostSettings,
  resolveGitHubHosts,
  saveGitHubHostSettings,
  type GitHubHostChange,
} from "./GitHubHostSettings.logic";
import { SettingsRow, SettingsSection } from "./SettingsLayout";
import "./source-control-settings.css";
import {
  resolveSelectedSourceControlEnvironment,
  resolveSourceControlEnvironments,
  type SourceControlEnvironmentOption,
} from "./sourceControlEnvironmentSettings";

/** Sentinel option value meaning "follow the GitHub CLI's active account". */
const ACTIVE_CLI_ACCOUNT = "__active_cli_account__";

export interface GitHubHostSettingsProps {
  readonly readOnly?: boolean;
  readonly onPrimaryChanged?: (() => void) | undefined;
}

export function GitHubHostSettings({
  readOnly = false,
  onPrimaryChanged,
}: GitHubHostSettingsProps = {}) {
  const t = useT();
  const primary = useServerConfig();
  const remotes = useAtomValue(remoteEnvironmentConfigsAtom);
  const environments = resolveSourceControlEnvironments(primary, remotes);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  if (environments.length === 0 && selectedId === null) return null;

  const selected = resolveSelectedSourceControlEnvironment(environments, selectedId);
  const activeId = selected?.environmentId ?? selectedId;
  const connected =
    selected && (selected.isPrimary || connectedEnvironmentApi(selected.environmentId))
      ? selected
      : null;

  const environmentOptions: SimpleSelectOption[] = environments.map(({ environmentId, label }) => ({
    value: environmentId,
    label,
  }));
  if (!selected && selectedId !== null) {
    environmentOptions.push({
      value: selectedId,
      label: t("Disconnected environment"),
      disabled: true,
    });
  }

  return (
    <SettingsSection
      title={t("GitHub hosts")}
      description={
        connected
          ? t(
              "Configure per-host tokens, turn hosts on or off, or pin a GitHub CLI account without changing your active CLI login.",
            )
          : activeId
            ? t(
                "This environment is disconnected. Reconnect it to view or update GitHub host settings.",
              )
            : t("Connect an environment to manage GitHub host settings.")
      }
    >
      {environments.length > 1 || selectedId !== null ? (
        <SettingsRow
          title={t("Environment")}
          description={t("Choose which connected server stores these GitHub host settings.")}
          control={
            <SimpleSelect
              aria-label={t("GitHub host environment")}
              value={activeId ?? ""}
              options={environmentOptions}
              onValueChange={setSelectedId}
              disabled={environments.length === 0}
            />
          }
        />
      ) : null}
      {connected ? (
        <GitHubHostSettingsPanel
          key={connected.environmentId}
          environment={connected}
          readOnly={readOnly}
          onPrimaryChanged={connected.isPrimary ? onPrimaryChanged : undefined}
        />
      ) : (
        <p role="status" className="sc-status">
          {t("The selected environment is disconnected.")}
        </p>
      )}
    </SettingsSection>
  );
}

function GitHubHostSettingsPanel({
  environment,
  readOnly,
  onPrimaryChanged,
}: {
  readonly environment: SourceControlEnvironmentOption;
  readonly readOnly: boolean;
  readonly onPrimaryChanged: (() => void) | undefined;
}) {
  const t = useT();
  const queryClient = useQueryClient();
  const { environmentId, isPrimary, config } = environment;
  const accountsQuery = useQuery({
    ...gitEnvironmentQueryOptions(config.cwd, environmentId as EnvironmentId),
    refetchInterval: false,
    retry: false,
  });

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tokenDrafts, setTokenDrafts] = useState<Record<string, string>>({});
  const [customHostDraft, setCustomHostDraft] = useState("");
  const [customTokenDraft, setCustomTokenDraft] = useState("");

  useEffect(() => {
    setError(null);
    setTokenDrafts({});
    setCustomHostDraft("");
    setCustomTokenDraft("");
  }, [environmentId]);

  const { hosts, tokens } = readGitHubHostSettings(config.settings);
  const rawAccounts = accountsQuery.data?.gitHub.accounts ?? [];
  const accountGroups = groupGitHubHostAccounts(rawAccounts);
  const hostList = resolveGitHubHosts({
    hosts,
    tokens,
    accounts: rawAccounts,
  });

  const applyChange = async (change: GitHubHostChange): Promise<boolean> => {
    if (saving || readOnly) return false;
    setError(null);
    setSaving(true);
    try {
      const api = isPrimary ? ensureNativeApi() : connectedEnvironmentApi(environmentId);
      if (!api) {
        setError(t("This environment disconnected before the settings could be saved."));
        return false;
      }
      const isCurrentConnection = () =>
        isPrimary ? ensureNativeApi() === api : connectedEnvironmentApi(environmentId) === api;

      const result = await saveGitHubHostSettings({
        api: api.server,
        environmentId,
        isCurrentConnection,
        change,
      });

      if (!result.ok) {
        setError(
          result.reason === "invalid-host"
            ? t("Enter a valid GitHub hostname (for example, ghe.example.com).")
            : result.reason === "missing-secret-provider"
              ? t("Configure a secret provider on this environment to use this reference.")
              : result.reason === "settings-unavailable"
                ? t("Update this environment to manage GitHub hosts.")
                : t("This environment changed before the settings could be saved."),
        );
        return false;
      }

      if (isCurrentConnection()) {
        if (isPrimary) {
          patchServerSettings({ sourceControlHosts: result.sourceControlHosts }, (current) =>
            current === config.settings
              ? { ...current, sourceControlHosts: result.sourceControlHosts }
              : current,
          );
          onPrimaryChanged?.();
        } else {
          applyRemoteSettingsFields(environmentId, config.settings, {
            sourceControlHosts: result.sourceControlHosts,
          });
        }
        void queryClient.invalidateQueries({
          queryKey: ["source-control-discovery", isPrimary ? null : environmentId],
        });
      }
      return true;
    } catch (cause) {
      setError(
        cause instanceof Error && /settings:write|permission|forbidden/i.test(cause.message)
          ? t("This connection needs permission to write settings.")
          : t("Could not save GitHub host settings on this environment."),
      );
      return false;
    } finally {
      setSaving(false);
    }
  };

  const handleSaveHostToken = async (host: string, draft: string) => {
    const ok = await applyChange({ kind: "token", host, draft });
    if (ok) {
      setTokenDrafts((prev) => {
        const { [host]: _cleared, ...rest } = prev;
        return rest;
      });
    }
  };

  const handleAddCustomHost = async () => {
    const trimmedHost = customHostDraft.trim();
    const trimmedToken = customTokenDraft.trim();
    if (!trimmedHost || !trimmedToken) return;
    if (!isValidGitHubHost(trimmedHost)) {
      setError(t("Enter a valid GitHub hostname (for example, ghe.example.com)."));
      return;
    }
    const ok = await applyChange({
      kind: "token",
      host: trimmedHost,
      draft: trimmedToken,
    });
    if (ok) {
      setCustomHostDraft("");
      setCustomTokenDraft("");
    }
  };

  return (
    <>
      {hostList.map((host) => {
        const choice = hosts[host];
        const enabled = choice?.enabled ?? true;
        const savedToken = tokens[host] ?? "";
        const hasToken = savedToken.length > 0;
        const hostGroup = accountGroups.get(host);
        const pinnedAccount = choice?.account;
        const matchedAccount = findPinnedGitHubAccount(hostGroup, pinnedAccount);
        const isStalePin =
          pinnedAccount !== undefined && accountsQuery.isSuccess && matchedAccount === null;
        const pinSelectValue = matchedAccount ? matchedAccount.key : ACTIVE_CLI_ACCOUNT;
        const draft = tokenDrafts[host] ?? "";

        const description = !enabled
          ? t("Disabled on this environment.")
          : hasToken
            ? t("Saved on the server. It is never shown again.")
            : matchedAccount
              ? t("Pinned to GitHub CLI account {account}.", { account: matchedAccount.login })
              : pinnedAccount
                ? t("Pinned to GitHub CLI account {account}.", { account: pinnedAccount })
                : t("Optional. Used before {envVar} and the {cliName} login for this host.", {
                    envVar: host === DEFAULT_GITHUB_HOST ? "GH_TOKEN" : "GH_ENTERPRISE_TOKEN",
                    cliName: "gh",
                  });

        const accountOptions: SimpleSelectOption[] = hostGroup
          ? [
              {
                value: ACTIVE_CLI_ACCOUNT,
                label: hostGroup.activeAccount
                  ? t("Active gh account ({account})", { account: hostGroup.activeAccount })
                  : t("Active gh account"),
              },
              ...hostGroup.accounts.map((account) => ({
                value: account.key,
                label: account.login,
              })),
            ]
          : [];

        return (
          <SettingsRow
            key={`${environmentId}:${host}`}
            title={host}
            description={description}
            control={
              <Switch
                checked={enabled}
                disabled={saving || readOnly}
                aria-label={t("Use GitHub on {host}", { host })}
                onCheckedChange={(checked) => {
                  void applyChange({
                    kind: "host",
                    host,
                    enabled: Boolean(checked),
                  });
                }}
              />
            }
          >
            <Details className="sc-advanced" defaultOpen={hasToken || pinnedAccount !== undefined}>
              <Summary>{t("Token and account")}</Summary>
              <div className="sc-advanced-body">
                {!readOnly ? (
                  hasToken ? (
                    <div className="sc-field-row">
                      <span className="sc-field-label">{t("Access token")}</span>
                      <span className="sc-meta">{t("Saved on the server")}</span>
                      <Button
                        size="sm"
                        variant="outline"
                        aria-label={t("Remove token for {host}", { host })}
                        disabled={saving}
                        onClick={() => void applyChange({ kind: "token", host, draft: "" })}
                      >
                        {t("Remove token")}
                      </Button>
                    </div>
                  ) : (
                    <form
                      aria-label={t("GitHub access token settings for {host}", { host })}
                      className="sc-field-row"
                      onSubmit={(event) => {
                        event.preventDefault();
                        if (draft.trim()) void handleSaveHostToken(host, draft);
                      }}
                    >
                      <Input
                        type="password"
                        autoComplete="off"
                        aria-label={t("GitHub access token for {host}", { host })}
                        placeholder={t("Paste token or op:// reference")}
                        value={draft}
                        disabled={saving}
                        onChange={(event) => {
                          const value = event.target.value;
                          setTokenDrafts((prev) => ({ ...prev, [host]: value }));
                          if (error) setError(null);
                        }}
                        className="w-56"
                      />
                      <Button
                        size="sm"
                        type="submit"
                        disabled={saving || draft.trim().length === 0}
                      >
                        {t("Save")}
                      </Button>
                    </form>
                  )
                ) : null}

                {hostGroup && hostGroup.accounts.length > 0 ? (
                  <div className="sc-field-row">
                    <span className="sc-field-label">{t("GitHub CLI account")}</span>
                    <SimpleSelect
                      aria-label={t("GitHub CLI account for {host}", { host })}
                      value={pinSelectValue}
                      disabled={saving || readOnly || !enabled}
                      options={accountOptions}
                      onValueChange={(value) => {
                        void applyChange({
                          kind: "host",
                          host,
                          account: value === ACTIVE_CLI_ACCOUNT ? null : value,
                        });
                      }}
                    />
                  </div>
                ) : null}

                {isStalePin ? (
                  <div className="sc-field-row">
                    <p className="sc-meta text-warning">
                      {t(
                        "Pinned account {account} is no longer signed in, so the active gh login is used.",
                        { account: pinnedAccount },
                      )}
                    </p>
                    {!readOnly ? (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={saving}
                        onClick={() => void applyChange({ kind: "host", host, account: null })}
                      >
                        {t("Use active login")}
                      </Button>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </Details>
          </SettingsRow>
        );
      })}

      {!readOnly ? (
        <SettingsRow
          title={t("Add GitHub host")}
          description={t("Save an access token for a GitHub Enterprise Server host.")}
        >
          <form
            aria-label={t("Add GitHub host")}
            className="mt-3 flex flex-wrap items-center gap-2"
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              void handleAddCustomHost();
            }}
          >
            <Input
              type="text"
              autoComplete="off"
              aria-label={t("GitHub host")}
              placeholder="ghe.example.com"
              value={customHostDraft}
              disabled={saving}
              onChange={(event) => {
                setCustomHostDraft(event.target.value);
                if (error) setError(null);
              }}
              className="w-44"
            />
            <Input
              type="password"
              autoComplete="off"
              aria-label={t("GitHub host access token")}
              placeholder={t("Paste token or op:// reference")}
              value={customTokenDraft}
              disabled={saving}
              onChange={(event) => {
                setCustomTokenDraft(event.target.value);
                if (error) setError(null);
              }}
              className="w-56"
            />
            <Button
              size="sm"
              type="submit"
              disabled={
                saving ||
                customHostDraft.trim().length === 0 ||
                customTokenDraft.trim().length === 0
              }
            >
              {t("Save")}
            </Button>
          </form>
        </SettingsRow>
      ) : null}

      {error ? (
        <p role="alert" className="sc-status" data-tone="error">
          {error}
        </p>
      ) : null}
    </>
  );
}

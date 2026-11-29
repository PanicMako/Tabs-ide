import { useAtomValue } from "@effect/atom-react";
import type { NativeApi, ServerSettingsPatch } from "@tabs/contracts";
import { TANSTACK_SOURCE_HOST } from "@tabs/shared/sourceControl";
import { useQueryClient } from "@tanstack/react-query";
import * as Option from "effect/Option";
import { useState } from "react";

import {
  applyRemoteSettingsFields,
  connectedEnvironmentApi,
  remoteEnvironmentConfigsAtom,
} from "~/connection/environmentApiRegistry";
import { useT } from "~/i18n/I18nProvider";
import { useSourceControlDiscovery } from "~/lib/sourceControlReactQuery";
import { ensureNativeApi } from "~/nativeApi";
import { patchServerSettings, useServerConfig } from "~/state/settings";

import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { SimpleSelect } from "../ui/simple-select";
import { Switch } from "../ui/switch";
import { RedactedSensitiveText } from "./RedactedSensitiveText";
import { SettingsRow, SettingsSection } from "./SettingsLayout";
import "./source-control-settings.css";
import {
  prepareSourceControlTokenForEnvironment,
  readPinnedSourceControlConfig,
  resolveSelectedSourceControlEnvironment,
  resolveSourceControlEnvironments,
  type SourceControlEnvironmentOption,
} from "./sourceControlEnvironmentSettings";

const kind = "tanstack-source";
const host = TANSTACK_SOURCE_HOST;
const activeLogin = "active CLI login";

type HostChange =
  | { readonly enabled: boolean }
  | { readonly account: string | null }
  | { readonly token: string | null };

export function TanStackSourceSettings() {
  const t = useT();
  const primary = useServerConfig();
  const remotes = useAtomValue(remoteEnvironmentConfigsAtom);
  const environments = resolveSourceControlEnvironments(primary, remotes);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const environment = resolveSelectedSourceControlEnvironment(environments, selectedId);
  const connected =
    environment && (environment.isPrimary || connectedEnvironmentApi(environment.environmentId));
  const options = environments.map(({ environmentId, label }) => ({ value: environmentId, label }));
  if (!environment && selectedId !== null) {
    options.push({ value: selectedId, label: t("Disconnected environment") });
  }

  return (
    <SettingsSection title="TanStack Source">
      {environments.length > 1 || selectedId !== null ? (
        <SettingsRow
          title={t("Environment")}
          description={t("Choose which connected server uses these credentials.")}
          control={
            <SimpleSelect
              aria-label={t("TanStack Source environment")}
              value={environment?.environmentId ?? selectedId ?? ""}
              options={options}
              onValueChange={setSelectedId}
            />
          }
        />
      ) : null}
      {connected && environment ? (
        <TanStackSourceHostSettings key={environment.environmentId} environment={environment} />
      ) : (
        <p role="status" className="sc-status">
          {t("Connect the environment to manage its TanStack Source settings.")}
        </p>
      )}
    </SettingsSection>
  );
}

function TanStackSourceHostSettings({
  environment,
}: {
  readonly environment: SourceControlEnvironmentOption;
}) {
  const t = useT();
  const { config, environmentId, isPrimary } = environment;
  const queryClient = useQueryClient();
  const discoveryId = isPrimary ? null : environmentId;
  const discovery = useSourceControlDiscovery(discoveryId);
  const source = discovery.data?.sourceControlProviders.find((provider) => provider.kind === kind);
  const auth = source?.auth;
  const settings = config.settings.sourceControlHosts?.[kind];
  const enabled = settings?.hosts[host]?.enabled !== false;
  const pinned = settings?.hosts[host]?.account;
  const hasToken = Boolean(settings?.tokens[host]);
  const accounts = auth?.accounts?.filter((account) => account.host === host) ?? [];
  const [showAccounts, setShowAccounts] = useState(false);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const getApi = (): NativeApi | null =>
    isPrimary ? ensureNativeApi() : connectedEnvironmentApi(environmentId);

  const save = async (change: HostChange): Promise<boolean> => {
    if (saving) return false;
    setSaving(true);
    setError(null);
    try {
      const api = getApi();
      const isCurrentConnection = () => getApi() === api;
      const owner =
        api &&
        (await readPinnedSourceControlConfig(api.server, environmentId, isCurrentConnection));
      if (!api || !owner) {
        setError(t("This environment changed before TanStack Source settings could be saved."));
        return false;
      }

      let patch: NonNullable<ServerSettingsPatch["sourceControlHosts"]>[typeof kind];
      if ("token" in change) {
        const token =
          change.token === null
            ? null
            : prepareSourceControlTokenForEnvironment(change.token, owner.settings.secretProviders);
        if (token === null && change.token !== null) {
          setError(t("Configure a secret provider on this environment to use this reference."));
          return false;
        }
        patch = { tokens: { [host]: token } };
      } else {
        patch = { hosts: { [host]: change } };
      }
      const saved = await api.server.updateSettings({ sourceControlHosts: { [kind]: patch } });
      if (!isCurrentConnection()) {
        setError(t("This environment disconnected before the save could be confirmed."));
        return false;
      }
      const confirmed = saved.sourceControlHosts?.[kind];
      const applied =
        confirmed &&
        ("token" in change
          ? Boolean(confirmed.tokens[host]) === (change.token !== null)
          : "enabled" in change
            ? (confirmed.hosts[host]?.enabled !== false) === change.enabled
            : (confirmed.hosts[host]?.account ?? null) === change.account);
      if (!applied) {
        setError(t("This environment did not confirm the TanStack Source settings change."));
        return false;
      }

      const fields = { sourceControlHosts: saved.sourceControlHosts };
      if (isPrimary) {
        patchServerSettings(fields, (current) =>
          current === config.settings ? { ...current, ...fields } : current,
        );
      } else {
        applyRemoteSettingsFields(environmentId, config.settings, fields);
      }
      void queryClient.invalidateQueries({
        queryKey: ["source-control-discovery", discoveryId],
      });
      return true;
    } catch (cause) {
      setError(
        cause instanceof Error && /settings:write|permission|forbidden/i.test(cause.message)
          ? t("This connection needs permission to write settings.")
          : t("Could not save TanStack Source settings on this environment."),
      );
      return false;
    } finally {
      setSaving(false);
    }
  };

  const accountOptions = [
    { value: activeLogin, label: t("Follow the active CLI login") },
    ...accounts.map(({ account, active }, index) => ({
      value: account,
      label: active
        ? t("{account} (active)", {
            account: showAccounts ? account : t("Account {number}", { number: index + 1 }),
          })
        : showAccounts
          ? account
          : t("Account {number}", { number: index + 1 }),
    })),
  ];
  if (pinned && !accounts.some(({ account }) => account === pinned)) {
    accountOptions.push({
      value: pinned,
      label: showAccounts
        ? t("{account} (unavailable)", { account: pinned })
        : t("Pinned login (unavailable)"),
    });
  }
  const authAccount = auth ? Option.getOrUndefined(auth.account) : undefined;
  const authDetail = auth ? Option.getOrUndefined(auth.detail) : undefined;

  return (
    <>
      <SettingsRow
        title={host}
        description={t(
          "Use TanStack Source for repositories, pull requests, and issues on this environment.",
        )}
        control={
          <Switch
            checked={enabled}
            disabled={saving}
            aria-label={t("Use TanStack Source on this environment")}
            onCheckedChange={(value) => void save({ enabled: value })}
          />
        }
      />
      <SettingsRow
        title={t("Access token")}
        description={
          hasToken
            ? t(
                "A token is saved on this environment. It takes precedence over SRC_TOKEN and the CLI login.",
              )
            : t("Optional. A saved token takes precedence over SRC_TOKEN and the CLI login.")
        }
        control={
          <form
            className="flex flex-wrap items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              const token = draft.trim();
              if (token) void save({ token }).then((saved) => saved && setDraft(""));
            }}
          >
            <Input
              type="password"
              autoComplete="off"
              aria-label={t("TanStack Source access token")}
              placeholder={t("Token or op:// reference")}
              value={draft}
              disabled={saving}
              onChange={(event) => setDraft(event.target.value)}
              className="w-52"
            />
            <Button size="sm" type="submit" disabled={saving || draft.trim() === ""}>
              {hasToken ? t("Replace token") : t("Save")}
            </Button>
            {hasToken ? (
              <Button
                size="sm"
                type="button"
                variant="outline"
                disabled={saving}
                onClick={() => void save({ token: null }).then((saved) => saved && setDraft(""))}
              >
                {t("Remove token")}
              </Button>
            ) : null}
          </form>
        }
      />
      <SettingsRow
        title={t("CLI account")}
        description={t("Pin a login to use when this environment has no saved token or SRC_TOKEN.")}
        control={
          <div className="flex flex-wrap items-center gap-2">
            {accountOptions.length > 1 ? (
              <Button
                size="sm"
                variant="ghost"
                aria-pressed={showAccounts}
                onClick={() => setShowAccounts((value) => !value)}
              >
                {showAccounts ? t("Hide account names") : t("Show account names")}
              </Button>
            ) : null}
            <SimpleSelect
              aria-label={t("TanStack Source CLI account")}
              value={pinned || activeLogin}
              options={accountOptions}
              disabled={saving || !enabled || accountOptions.length < 2}
              onValueChange={(account) =>
                void save({ account: account === activeLogin ? null : account })
              }
            />
          </div>
        }
      />
      <SettingsRow
        title={t("Authentication")}
        description={
          discovery.isError
            ? t("Could not check TanStack Source authentication on this environment.")
            : !enabled
              ? t("TanStack Source is turned off.")
              : (authDetail ??
                (auth?.status === "authenticated"
                  ? t("Signed in to TanStack Source.")
                  : t("Sign in on this environment with src auth login --web, then refresh.")))
        }
        status={
          authAccount && enabled ? (
            <RedactedSensitiveText
              value={authAccount}
              ariaLabel={t("Toggle TanStack Source account name visibility")}
              revealTooltip={t("Reveal TanStack Source account")}
              hideTooltip={t("Hide TanStack Source account")}
            />
          ) : undefined
        }
        control={
          <Button
            size="sm"
            variant="outline"
            disabled={saving || discovery.isFetching || !enabled}
            onClick={() => void discovery.refetch()}
          >
            {t("Refresh accounts")}
          </Button>
        }
      />
      {error ? (
        <p role="alert" className="sc-status" data-tone="error">
          {error}
        </p>
      ) : null}
    </>
  );
}

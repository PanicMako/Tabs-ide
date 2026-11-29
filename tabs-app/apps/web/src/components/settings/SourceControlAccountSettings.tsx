import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, GitHubAccount, ServerConfig } from "@tabs/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { remoteEnvironmentConfigsAtom } from "~/connection/environmentApiRegistry";
import { useConfirm } from "~/hooks/useConfirm";
import { useT } from "~/i18n/I18nProvider";
import {
  gitEnvironmentQueryOptions,
  gitHubLogoutMutationOptions,
  gitHubSwitchAccountMutationOptions,
  invalidateAfterAccountChange,
} from "~/lib/gitReactQuery";

import { EllipsisIcon } from "lucide-react";

import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { SimpleSelect, type SimpleSelectOption } from "../ui/simple-select";
import { GitHubRepositorySignInDialog } from "./GitHubRepositorySignInDialog";
import { RedactedSensitiveText } from "./RedactedSensitiveText";
import { SettingsRow, SettingsSection } from "./SettingsLayout";
import "./source-control-settings.css";

const defaultHost = "github.com";

export function SourceControlAccountSettings({
  primary,
  onUseTerminal,
  onPrimaryAccountChanged,
}: {
  readonly primary: ServerConfig | null;
  readonly onUseTerminal: (() => void) | undefined;
  readonly onPrimaryAccountChanged: () => void;
}) {
  const t = useT();
  const remotes = useAtomValue(remoteEnvironmentConfigsAtom);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const environments = primary ? [primary, ...remotes.values()] : [...remotes.values()];
  const config =
    selectedId === null
      ? environments[0]
      : environments.find(({ environment }) => environment.environmentId === selectedId);
  if (environments.length === 0 && selectedId === null) return null;

  const environmentOptions: SimpleSelectOption[] = environments.map(({ environment }) => ({
    value: environment.environmentId,
    label: environment.label,
  }));
  if (!config && selectedId !== null) {
    environmentOptions.push({
      value: selectedId,
      label: t("Disconnected environment"),
      disabled: true,
    });
  }
  const isPrimary = config?.environment.environmentId === primary?.environment.environmentId;
  return (
    <SettingsSection
      title={t("GitHub accounts")}
      description={t(
        "Switching GitHub CLI accounts affects every project using the same GitHub host on this environment.",
      )}
    >
      <SettingsRow
        title={t("Environment")}
        description=""
        control={
          <SimpleSelect
            aria-label={t("GitHub account environment")}
            options={environmentOptions}
            value={selectedId ?? config?.environment.environmentId ?? ""}
            onValueChange={setSelectedId}
            disabled={environments.length === 0}
          />
        }
      />
      {config ? (
        <GitHubHostAccounts
          key={config.environment.environmentId}
          config={config}
          onUseTerminal={isPrimary ? onUseTerminal : undefined}
          refreshDiscovery={isPrimary ? onPrimaryAccountChanged : undefined}
        />
      ) : (
        <p role="status" className="sc-status">
          {t("The selected environment is disconnected.")}
        </p>
      )}
    </SettingsSection>
  );
}

function GitHubHostAccounts({
  config,
  onUseTerminal,
  refreshDiscovery,
}: {
  readonly config: Pick<ServerConfig, "cwd" | "environment">;
  readonly onUseTerminal: (() => void) | undefined;
  readonly refreshDiscovery: (() => void) | undefined;
}) {
  const t = useT();
  const environmentId: EnvironmentId = config.environment.environmentId;
  const queryClient = useQueryClient();
  const options = { cwd: config.cwd, environmentId, queryClient };
  const query = useQuery({
    ...gitEnvironmentQueryOptions(config.cwd, environmentId),
    refetchInterval: false,
    retry: false,
  });
  const switchAccount = useMutation(gitHubSwitchAccountMutationOptions(options));
  const signOut = useMutation(gitHubLogoutMutationOptions(options));
  const { confirm, confirmDialog } = useConfirm();
  const [signInOpen, setSignInOpen] = useState(false);
  const [status, setStatus] = useState<{ error: boolean; message: string } | null>(null);
  const busy = switchAccount.isPending || signOut.isPending;
  const github = query.data?.gitHub;
  const byHost = new Map<string, GitHubAccount[]>([[defaultHost, []]]);
  for (const account of github?.accounts ?? []) {
    const accounts = byHost.get(account.host);
    if (accounts) accounts.push(account);
    else byHost.set(account.host, [account]);
  }

  const accountChanged = () => {
    refreshDiscovery?.();
    void queryClient.invalidateQueries({ queryKey: ["source-control-discovery", environmentId] });
  };

  const changeAccount = async (account: GitHubAccount, action: "switch" | "sign-out") => {
    const input = { host: account.host, login: account.authLogin ?? account.login };
    setStatus(null);
    if (action === "sign-out") {
      if (
        !(await confirm(
          t("Sign this account out of GitHub CLI on {host} in {environment}?", {
            host: account.host,
            environment: config.environment.label,
          }),
        ))
      )
        return;
    }
    try {
      await (action === "switch" ? switchAccount : signOut).mutateAsync(input);
      accountChanged();
      setStatus({
        error: false,
        message:
          action === "switch"
            ? t("Active GitHub account updated.")
            : t("Signed out of GitHub CLI."),
      });
    } catch {
      setStatus({
        error: true,
        message:
          action === "switch"
            ? t(
                "Could not switch the GitHub CLI account. Check authentication on this environment.",
              )
            : t("Could not sign out of GitHub CLI. Check authentication on this environment."),
      });
    }
  };

  return (
    <>
      <SettingsRow
        title="GitHub CLI"
        description={t(
          "Refresh after signing in or switching accounts from a terminal on this environment.",
        )}
        control={
          <Button
            size="sm"
            variant="outline"
            disabled={busy || query.isFetching}
            onClick={() => {
              setStatus(null);
              void query.refetch();
              accountChanged();
            }}
          >
            {t("Refresh accounts")}
          </Button>
        }
      />
      {query.isPending ? (
        <p role="status" className="sc-status">
          {t("Loading GitHub accounts…")}
        </p>
      ) : query.isError ? (
        <p role="alert" className="sc-status" data-tone="error">
          {t("Could not load GitHub accounts for this environment.")}
        </p>
      ) : !github?.cliInstalled ? (
        <p className="sc-status">
          {t("Install GitHub CLI on this environment to manage accounts.")}
        </p>
      ) : (
        [...byHost].map(([host, accounts]) => (
          <div key={host} data-slot="github-host-accounts">
            <div className="flex items-center justify-between gap-3 border-t border-border/60 pr-5">
              <p className="sc-host-head">{host}</p>
              {host === defaultHost && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => {
                    setStatus(null);
                    setSignInOpen(true);
                  }}
                >
                  {accounts.length > 0 ? t("Add GitHub account") : t("Sign in to GitHub")}
                </Button>
              )}
            </div>
            {accounts.length === 0 ? (
              <p className="sc-meta px-5 pb-3">{t("No stored GitHub CLI accounts.")}</p>
            ) : (
              <ul className="sc-list">
                {accounts.map((account) => (
                  <li key={account.authLogin ?? account.login} className="sc-account">
                    <span className="sc-avatar" aria-hidden="true">
                      {account.login.slice(0, 1)}
                    </span>
                    <div className="sc-account-text">
                      <span className="sc-account-login">
                        <RedactedSensitiveText
                          value={account.login}
                          ariaLabel={t("Toggle GitHub account name visibility")}
                          revealTooltip={t("Reveal GitHub account")}
                          hideTooltip={t("Hide GitHub account")}
                        />
                      </span>
                      {account.active ? <span className="sc-meta">{t("Active")}</span> : null}
                    </div>
                    <div className="sc-account-actions">
                      {!account.active && (
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={busy}
                          onClick={() => void changeAccount(account, "switch")}
                        >
                          {t("Make active")}
                        </Button>
                      )}
                      <Menu>
                        <MenuTrigger
                          render={
                            <Button
                              size="icon-sm"
                              variant="ghost"
                              disabled={busy}
                              aria-label={t("Account actions for {account}", {
                                account: account.login,
                              })}
                            />
                          }
                        >
                          <EllipsisIcon aria-hidden="true" />
                        </MenuTrigger>
                        <MenuPopup align="end">
                          <MenuItem
                            variant="destructive"
                            onClick={() => void changeAccount(account, "sign-out")}
                          >
                            {t("Sign out")}
                          </MenuItem>
                        </MenuPopup>
                      </Menu>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ))
      )}
      {status && (
        <p
          role={status.error ? "alert" : "status"}
          className="sc-status"
          data-tone={status.error ? "error" : undefined}
        >
          {status.message}
        </p>
      )}
      {signInOpen && (
        <GitHubRepositorySignInDialog
          environmentId={environmentId}
          onClose={() => setSignInOpen(false)}
          onComplete={() => {
            setSignInOpen(false);
            void invalidateAfterAccountChange(queryClient, environmentId);
            accountChanged();
            setStatus({ error: false, message: t("Signed in to GitHub.") });
          }}
          onUseTerminal={
            onUseTerminal &&
            (() => {
              setSignInOpen(false);
              onUseTerminal();
            })
          }
        />
      )}
      {confirmDialog}
    </>
  );
}

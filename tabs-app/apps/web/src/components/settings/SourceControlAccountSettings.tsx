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

import { Button } from "../ui/button";
import { SimpleSelect, type SimpleSelectOption } from "../ui/simple-select";
import { GitHubRepositorySignInDialog } from "./GitHubRepositorySignInDialog";
import { RedactedSensitiveText } from "./RedactedSensitiveText";
import { SettingsRow, SettingsSection } from "./SettingsLayout";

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
        <p role="status" className="px-5 py-4 text-sm text-muted-foreground">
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
        <p role="status" className="px-5 py-4 text-sm text-muted-foreground">
          {t("Loading GitHub accounts…")}
        </p>
      ) : query.isError ? (
        <p role="alert" className="px-5 py-4 text-sm text-destructive">
          {t("Could not load GitHub accounts for this environment.")}
        </p>
      ) : !github?.cliInstalled ? (
        <p className="px-5 py-4 text-sm text-muted-foreground">
          {t("Install GitHub CLI on this environment to manage accounts.")}
        </p>
      ) : (
        [...byHost].map(([host, accounts]) => (
          <SettingsRow
            key={host}
            title={host}
            description={
              accounts.length > 0 ? t("GitHub CLI accounts") : t("No stored GitHub CLI accounts.")
            }
            control={
              host === defaultHost && (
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
              )
            }
          >
            {accounts.map((account) => (
              <div
                key={account.authLogin ?? account.login}
                className="mt-2 flex flex-wrap items-center justify-between gap-2"
              >
                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                  <RedactedSensitiveText
                    value={account.login}
                    ariaLabel={t("Toggle GitHub account name visibility")}
                    revealTooltip={t("Reveal GitHub account")}
                    hideTooltip={t("Hide GitHub account")}
                  />
                  {account.active && <span>{t("Active")}</span>}
                </div>
                <div className="flex items-center gap-2">
                  {!account.active && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() => void changeAccount(account, "switch")}
                    >
                      {t("Make active")}
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => void changeAccount(account, "sign-out")}
                  >
                    {t("Sign out")}
                  </Button>
                </div>
              </div>
            ))}
          </SettingsRow>
        ))
      )}
      {status && (
        <p
          role={status.error ? "alert" : "status"}
          className={status.error ? "px-5 py-3 text-sm text-destructive" : "px-5 py-3 text-sm"}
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

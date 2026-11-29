import { RemoteCloneProviderSettings } from "./RemoteCloneProviderSettings";
import { CommitDraftSettings } from "./CommitDraftSettings";
import { SourceControlFlowSettings } from "./SourceControlFlowSettings";
import { SourceControlWritingSettings } from "./SourceControlWritingSettings";
import { useState } from "react";
import * as Option from "effect/Option";
import { Badge } from "~/components/ui/badge";
import { Switch } from "~/components/ui/switch";
import { Button } from "~/components/ui/button";
import { useSourceControlDiscovery } from "~/lib/sourceControlReactQuery";
import { ChevronDownIcon, RefreshCwIcon, DownloadIcon, LogInIcon } from "lucide-react";
import {
  GitHubIcon,
  GitLabIcon,
  AzureDevOpsIcon,
  BitbucketIcon,
  ForgejoIcon,
  GitCafeIcon,
  CursorOriginIcon,
  TanStackSourceIcon,
  GitIcon,
  JujutsuIcon,
} from "~/components/Icons";
import { cn } from "~/lib/utils";
import { RedactedSensitiveText } from "./RedactedSensitiveText";
import { SettingsSection, SettingsPageTitle } from "./SettingsLayout";
import { BitbucketTokenSettings } from "./BitbucketTokenSettings";
import { GitHubHostSettings } from "./GitHubHostSettings";
import { GitCafeTokenSettings } from "./GitCafeTokenSettings";
import { TanStackSourceSettings } from "./TanStackSourceSettings";
import { SourceControlAccountSettings } from "./SourceControlAccountSettings";
import { useServerConfig } from "~/state/settings";
import { useSettings, useUpdateSettings } from "~/hooks/useSettings";
import { renderMessageSlot, useT } from "~/i18n/I18nProvider";
import { isProjectCloneProviderOffered, PROJECT_CLONE_PROVIDERS } from "../CommandPalette.logic";

const SOURCE_CONTROL_COMMANDS: Record<string, { name: string; install?: string; login?: string }> =
  {
    github: {
      name: "GitHub CLI",
      install: "brew install gh",
      login: "gh auth login",
    },
    gitlab: {
      name: "GitLab CLI",
      install: "brew install glab",
      login: "glab auth login",
    },
    "azure-devops": {
      name: "Azure CLI",
      install: "brew install azure-cli && az extension add --name azure-devops",
      login: "az login",
    },
    git: {
      name: "Git",
      install: "brew install git",
    },
    jujutsu: {
      name: "Jujutsu",
      install: "brew install jujutsu",
    },
  };

const SOURCE_CONTROL_PROVIDER_ICONS = {
  github: GitHubIcon,
  gitlab: GitLabIcon,
  "azure-devops": AzureDevOpsIcon,
  bitbucket: BitbucketIcon,
  forgejo: ForgejoIcon,
  gitcafe: GitCafeIcon,
  "cursor-origin": CursorOriginIcon,
  "tanstack-source": TanStackSourceIcon,
};

const SOURCE_CONTROL_PROVIDER_LABELS: Record<string, string> = {
  github: "GitHub",
  gitlab: "GitLab",
  "azure-devops": "Azure DevOps",
  bitbucket: "Bitbucket",
  forgejo: "Forgejo / Gitea",
  gitcafe: "GitCafe",
  "cursor-origin": "Cursor Origin",
  "tanstack-source": "TanStack Source",
};

const VCS_ICONS = {
  git: GitIcon,
  jujutsu: JujutsuIcon,
};

function itemStatusDot(item: {
  available?: boolean;
  cliAvailable?: boolean;
  authenticated?: boolean;
}) {
  const available = item.available ?? item.cliAvailable ?? false;
  if (!available) return "bg-muted-foreground/35";
  if ("authenticated" in item && !item.authenticated) return "bg-warning";
  return "bg-success";
}

interface SourceControlSettingsPanelProps {
  readonly startProviderAction: (input: {
    provider: any;
    providerName: string;
    command: string;
    kind: "install" | "login" | "update";
  }) => void;
  readonly providerActionBusy: boolean;
}

export function SourceControlSettingsPanel({
  startProviderAction,
  providerActionBusy,
}: SourceControlSettingsPanelProps) {
  const t = useT();
  const { data, isLoading, error, refetch, isFetching } = useSourceControlDiscovery();
  const primaryConfig = useServerConfig();
  const supportsOfferedProviders =
    primaryConfig?.environment.capabilities.offeredSourceControlProviders === true;
  const offeredProviders = useSettings((settings) => settings.offeredSourceControlProviders);
  const { updateSettings } = useUpdateSettings();
  const [isJjExpanded, setIsJjExpanded] = useState(false);
  const useGitHubTerminal = () => {
    startProviderAction({
      provider: "github",
      providerName: "GitHub CLI",
      command: "gh auth login",
      kind: "login",
    });
  };

  const accounts = (
    <SourceControlAccountSettings
      primary={primaryConfig}
      onUseTerminal={providerActionBusy ? undefined : useGitHubTerminal}
      onPrimaryAccountChanged={() => void refetch()}
    />
  );

  const handleScan = () => {
    refetch();
  };

  const scanButton = (
    <Button
      size="icon-xs"
      variant="ghost"
      className="size-5 rounded-full p-0 text-muted-foreground hover:text-foreground"
      onClick={handleScan}
      disabled={isLoading || isFetching}
      aria-label={t("Rescan server environment")}
    >
      <RefreshCwIcon className={cn("size-3.5", (isLoading || isFetching) && "animate-spin")} />
    </Button>
  );

  if (isLoading && !data) {
    return (
      <div className="space-y-6">
        <div data-slot="settings-page-header" className="mb-2 space-y-1.5">
          <SettingsPageTitle className="mb-2">{t("Source Control")}</SettingsPageTitle>
          <p className="text-sm text-muted-foreground">
            {t(
              "Manage version control systems, code hosting providers, and authentication status.",
            )}
          </p>
        </div>
        <CommitDraftSettings />
        <SourceControlFlowSettings />
        <SourceControlWritingSettings />
        <RemoteCloneProviderSettings />
        {accounts}
        <GitHubHostSettings onPrimaryChanged={() => void refetch()} />
        <TanStackSourceSettings />
        <SettingsSection title={t("Version Control")} headerAction={scanButton}>
          <div className="p-6 text-center text-xs text-muted-foreground">
            {t("Scanning environment...")}
          </div>
        </SettingsSection>
      </div>
    );
  }

  if (error) {
    return (
      <div className="space-y-6">
        <div data-slot="settings-page-header" className="mb-2 space-y-1.5">
          <SettingsPageTitle className="mb-2">{t("Source Control")}</SettingsPageTitle>
          <p className="text-sm text-muted-foreground">
            {t(
              "Manage version control systems, code hosting providers, and authentication status.",
            )}
          </p>
        </div>
        <CommitDraftSettings />
        <SourceControlFlowSettings />
        <SourceControlWritingSettings />
        <RemoteCloneProviderSettings />
        {accounts}
        <GitHubHostSettings onPrimaryChanged={() => void refetch()} />
        <TanStackSourceSettings />
        <SettingsSection title={t("Version Control")} headerAction={scanButton}>
          <div className="p-6 text-center text-xs text-destructive">
            {t("Failed to scan environment: {error}", {
              error: error instanceof Error ? error.message : String(error),
            })}
          </div>
        </SettingsSection>
      </div>
    );
  }

  const vcs = (data?.versionControlSystems ?? []).map((item) => ({
    system: item.kind === "jj" ? "jujutsu" : item.kind,
    available: item.status === "available",
    version: Option.getOrNull(item.version),
  }));
  const providers = (data?.sourceControlProviders ?? []).map((item) => ({
    provider: item.kind,
    cliAvailable: item.status === "available",
    authenticated: item.auth.status === "authenticated",
    authenticatedAs: Option.getOrNull(item.auth.account),
    version: Option.getOrNull(item.version),
    installInstructions: item.installHint,
  }));

  return (
    <div className="space-y-6">
      <div data-slot="settings-page-header">
        <div className="space-y-1.5">
          <SettingsPageTitle className="mb-2">{t("Source Control")}</SettingsPageTitle>
          <p className="text-sm text-muted-foreground">
            {t(
              "Manage version control systems, code hosting providers, and authentication status.",
            )}
          </p>
        </div>
        <div
          data-slot="settings-divider"
          className="h-[5px] w-full my-5 rounded-full dark:block hidden"
          style={{ background: "linear-gradient(to right, rgba(255,255,255,0.25), transparent)" }}
        />
        <div
          data-slot="settings-divider"
          className="h-[5px] w-full my-5 rounded-full dark:hidden block"
          style={{ background: "linear-gradient(to right, rgba(0,0,0,0.12), transparent)" }}
        />
      </div>

      <CommitDraftSettings />
      <SourceControlFlowSettings />
      <SourceControlWritingSettings />
      <RemoteCloneProviderSettings />
      {accounts}
      <GitHubHostSettings onPrimaryChanged={() => void refetch()} />
      <TanStackSourceSettings />
      <SettingsSection title={t("Version Control")} headerAction={scanButton}>
        {vcs.map((item) => {
          const Icon = VCS_ICONS[item.system as keyof typeof VCS_ICONS];
          const dotClassName = itemStatusDot(item);
          const hasDetails = item.system === "jujutsu";
          const isExpanded = item.system === "jujutsu" && isJjExpanded;

          return (
            <div key={item.system} className="border-t border-border/60 first:border-t-0">
              <div className="px-4 py-3.5 sm:px-5">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      {Icon && (
                        <span className="relative inline-flex size-5 shrink-0 items-center justify-center">
                          <Icon className="size-4.5 text-foreground/80" aria-hidden />
                          <span
                            className={cn(
                              "pointer-events-none absolute -left-0.5 -top-0.5 size-2 rounded-full ring-2 ring-background",
                              dotClassName,
                            )}
                            aria-hidden
                          />
                        </span>
                      )}
                      <span className="truncate text-[13px] font-semibold tracking-[-0.01em] text-foreground capitalize">
                        {item.system}
                      </span>
                      {item.version ? (
                        <code className="text-xs text-muted-foreground">{item.version}</code>
                      ) : null}
                      {item.system === "jujutsu" && (
                        <Badge variant="warning" size="sm">
                          {t("Coming Soon")}
                        </Badge>
                      )}
                      {item.available && (
                        <Badge variant="success" size="sm">
                          {t("Available")}
                        </Badge>
                      )}
                    </div>
                    <p className="flex min-w-0 flex-wrap items-center gap-x-1 text-xs text-muted-foreground/80">
                      {item.system === "git" ? (
                        <span>{t("Git is configured and available for code operations.")}</span>
                      ) : (
                        <span>{t("Support for Jujutsu is coming soon.")}</span>
                      )}
                    </p>
                  </div>
                  <div className="flex w-full shrink-0 items-center gap-2 sm:w-auto sm:justify-end">
                    {!item.available && SOURCE_CONTROL_COMMANDS[item.system]?.install && (
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 gap-1.5 px-2.5 text-xs"
                        disabled={providerActionBusy}
                        onClick={() =>
                          startProviderAction({
                            provider: item.system,
                            providerName: SOURCE_CONTROL_COMMANDS[item.system]!.name,
                            command: SOURCE_CONTROL_COMMANDS[item.system]!.install!,
                            kind: "install",
                          })
                        }
                      >
                        <DownloadIcon className="size-3.5" />
                        {t("Install")}
                      </Button>
                    )}
                    {hasDetails && (
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground"
                        onClick={() => setIsJjExpanded((open) => !open)}
                      >
                        <ChevronDownIcon
                          className={cn(
                            "size-3.5 transition-transform",
                            isExpanded && "rotate-180",
                          )}
                        />
                      </Button>
                    )}
                    <Switch checked={item.available} disabled />
                  </div>
                </div>
              </div>
              {hasDetails && isExpanded && (
                <div className="border-t border-border/60 bg-muted/10 px-4 py-3 text-xs text-muted-foreground sm:px-5">
                  {t(
                    "Jujutsu (jj) is a next-generation Git-compatible version control system. Support for local Jujutsu workspaces is coming in a future release.",
                  )}
                </div>
              )}
            </div>
          );
        })}
      </SettingsSection>

      <SettingsSection
        title={t("Source Control Providers")}
        description={
          supportsOfferedProviders
            ? t("Choose which hosts appear when cloning a project.")
            : undefined
        }
      >
        {providers.map((item) => {
          const Icon =
            item.provider in SOURCE_CONTROL_PROVIDER_ICONS
              ? SOURCE_CONTROL_PROVIDER_ICONS[
                  item.provider as keyof typeof SOURCE_CONTROL_PROVIDER_ICONS
                ]
              : null;
          const dotClassName = itemStatusDot(item);
          const cloneProvider = PROJECT_CLONE_PROVIDERS.find((kind) => kind === item.provider);
          const providerLabel = SOURCE_CONTROL_PROVIDER_LABELS[item.provider] ?? item.provider;

          return (
            <div key={item.provider} className="border-t border-border/60 first:border-t-0">
              <div className="px-4 py-3.5 sm:px-5">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      {Icon && (
                        <span className="relative inline-flex size-5 shrink-0 items-center justify-center">
                          <Icon className="size-4.5 text-foreground/80" aria-hidden />
                          <span
                            className={cn(
                              "pointer-events-none absolute -left-0.5 -top-0.5 size-2 rounded-full ring-2 ring-background",
                              dotClassName,
                            )}
                            aria-hidden
                          />
                        </span>
                      )}
                      <span className="truncate text-[13px] font-semibold tracking-[-0.01em] text-foreground capitalize">
                        {providerLabel}
                      </span>
                      {item.cliAvailable && item.version ? (
                        <code className="text-xs text-muted-foreground">{item.version}</code>
                      ) : null}
                      {item.cliAvailable && !item.authenticated && (
                        <Badge variant="warning" size="sm">
                          {t("Not authenticated")}
                        </Badge>
                      )}
                      {item.cliAvailable && item.authenticated && (
                        <Badge variant="success" size="sm">
                          {t("Authenticated")}
                        </Badge>
                      )}
                    </div>
                    <div className="text-xs text-muted-foreground/80">
                      {item.cliAvailable ? (
                        item.authenticated ? (
                          <span>
                            {renderMessageSlot(
                              t(
                                "Authenticated as {account}. Pull request and issue integrations are enabled.",
                              ),
                              "account",
                              <strong>
                                <RedactedSensitiveText
                                  value={item.authenticatedAs}
                                  ariaLabel={t("Toggle source control account visibility")}
                                  revealTooltip={t("Click to reveal account")}
                                  hideTooltip={t("Click to hide account")}
                                />
                              </strong>,
                            )}
                          </span>
                        ) : (
                          <span>
                            {renderMessageSlot(
                              t(
                                "CLI is installed, but not authenticated. Run the authentication command for {provider} on your server host to enable pull request integrations.",
                              ),
                              "provider",
                              <strong>{item.provider}</strong>,
                            )}
                          </span>
                        )
                      ) : (
                        <span className="text-muted-foreground/60 leading-relaxed block">
                          {item.installInstructions}
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="flex w-full shrink-0 items-center gap-2 sm:w-auto sm:justify-end">
                    {!item.cliAvailable && SOURCE_CONTROL_COMMANDS[item.provider]?.install && (
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 gap-1.5 px-2.5 text-xs"
                        disabled={providerActionBusy}
                        onClick={() =>
                          startProviderAction({
                            provider: item.provider,
                            providerName: SOURCE_CONTROL_COMMANDS[item.provider]!.name,
                            command: SOURCE_CONTROL_COMMANDS[item.provider]!.install!,
                            kind: "install",
                          })
                        }
                      >
                        <DownloadIcon className="size-3.5" />
                        {t("Install")}
                      </Button>
                    )}
                    {item.cliAvailable &&
                      item.provider !== "github" &&
                      !item.authenticated &&
                      SOURCE_CONTROL_COMMANDS[item.provider]?.login && (
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-7 gap-1.5 px-2.5 text-xs"
                          disabled={providerActionBusy}
                          onClick={() =>
                            startProviderAction({
                              provider: item.provider,
                              providerName: SOURCE_CONTROL_COMMANDS[item.provider]!.name,
                              command: SOURCE_CONTROL_COMMANDS[item.provider]!.login!,
                              kind: "login",
                            })
                          }
                        >
                          <LogInIcon className="size-3.5" />
                          {t("Sign in")}
                        </Button>
                      )}
                    {supportsOfferedProviders && cloneProvider && (
                      <label className="flex items-center gap-2 text-xs text-muted-foreground">
                        <span>{t("Offer in project picker")}</span>
                        <Switch
                          aria-label={t("Offer {provider} in the project picker", {
                            provider: providerLabel,
                          })}
                          checked={isProjectCloneProviderOffered(cloneProvider, offeredProviders)}
                          onCheckedChange={(checked) =>
                            void updateSettings({
                              offeredSourceControlProviders: { [cloneProvider]: checked },
                            })
                          }
                        />
                      </label>
                    )}
                  </div>
                </div>
              </div>
            </div>
          );
        })}
      </SettingsSection>

      <BitbucketTokenSettings onPrimaryChanged={() => void refetch()} />
      <GitCafeTokenSettings />

      <p className="text-xs text-muted-foreground/60 px-0.5">
        {t(
          "Install the required CLI tools to enable provider authentication and pull request integrations. Tabs scans your environment automatically — hit the refresh icon above to re-scan.",
        )}
      </p>
    </div>
  );
}

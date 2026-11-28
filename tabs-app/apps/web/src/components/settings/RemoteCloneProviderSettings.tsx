import { useAtomValue } from "@effect/atom-react";
import { useState } from "react";

import {
  applyRemoteSettingsFields,
  connectedEnvironmentApi,
  remoteEnvironmentConfigsAtom,
} from "~/connection/environmentApiRegistry";
import { useT } from "~/i18n/I18nProvider";
import {
  isProjectCloneProviderOffered,
  PROJECT_CLONE_PROVIDERS,
  type ProjectCloneProvider,
} from "../CommandPalette.logic";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { SettingsSection, SettingsRow } from "./SettingsLayout";

const providerLabels: Record<ProjectCloneProvider, string> = {
  github: "GitHub",
  "azure-devops": "Azure DevOps",
  bitbucket: "Bitbucket",
  gitlab: "GitLab",
  forgejo: "Forgejo / Gitea",
  gitcafe: "GitCafe",
  "cursor-origin": "Cursor Origin",
  "tanstack-source": "TanStack Source",
};

export function RemoteCloneProviderSettings() {
  const t = useT();
  const remote = useAtomValue(remoteEnvironmentConfigsAtom);
  const [environmentId, setEnvironmentId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const supported = [...remote.values()].filter(
    ({ environment }) => environment.capabilities.offeredSourceControlProviders === true,
  );
  const config =
    supported.find(({ environment }) => environment.environmentId === environmentId) ??
    supported[0];
  if (!config) return null;

  const save = async (provider: ProjectCloneProvider, offered: boolean) => {
    const id = config.environment.environmentId;
    setSaving(true);
    try {
      const api = connectedEnvironmentApi(id);
      if (!api) throw new Error("The environment disconnected.");
      const saved = await api.server.updateSettings({
        offeredSourceControlProviders: { [provider]: offered },
      });
      applyRemoteSettingsFields(id, config.settings, {
        offeredSourceControlProviders: saved.offeredSourceControlProviders,
      });
    } catch {
      toastManager.add({ type: "error", title: t("Could not save project picker settings") });
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingsSection
      title={t("Project picker on connected environments")}
      description={t("Choose which hosts appear when cloning a project.")}
    >
      <SettingsRow
        title={t("Environment")}
        description=""
        control={
          <Select
            value={config.environment.environmentId}
            onValueChange={setEnvironmentId}
            disabled={saving}
          >
            <SelectTrigger size="sm" aria-label={t("Project picker environment")}>
              <SelectValue>{config.environment.label}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {supported.map(({ environment }) => (
                <SelectItem key={environment.environmentId} value={environment.environmentId}>
                  {environment.label}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
      {PROJECT_CLONE_PROVIDERS.map((provider) => (
        <SettingsRow
          key={provider}
          title={providerLabels[provider]}
          description=""
          control={
            <Switch
              aria-label={t("Offer {provider} in the project picker", {
                provider: providerLabels[provider],
              })}
              checked={isProjectCloneProviderOffered(
                provider,
                config.settings.offeredSourceControlProviders,
              )}
              disabled={saving}
              onCheckedChange={(offered) => void save(provider, offered)}
            />
          }
        />
      ))}
    </SettingsSection>
  );
}

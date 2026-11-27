import type {
  EnvironmentId,
  ManagedPolicySummary,
  ProjectId,
  ServerSettings,
  ServerSettingsPatch,
} from "@tabs/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useSyncExternalStore } from "react";
import {
  environmentApi,
  environmentConfig,
  isPrimaryEnvironment,
  onEnvironmentApiRegistryEvent,
} from "~/connection/environmentApiRegistry";
import { serverConfigQueryOptions, serverQueryKeys } from "~/lib/serverReactQuery";
import { policyForLockedSetting } from "~/state/managedPolicy";
import { useServerConfig } from "~/state/settings";
import { useSettings, useUpdateSettings } from "~/hooks/useSettings";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SettingsRow, SettingsSection } from "./SettingsLayout";
import {
  OVERRIDE_CHOICES,
  overrideChoiceLabel,
  overrideChoiceOf,
  overridePatchValue,
  type OverrideChoice,
} from "./projectOverrides.logic";

function OverrideSelect({
  label,
  choice,
  globalValue,
  disabled,
  onChange,
}: {
  label: string;
  choice: OverrideChoice;
  globalValue: boolean;
  disabled: boolean;
  onChange: (choice: OverrideChoice) => void;
}) {
  return (
    <Select
      disabled={disabled}
      value={choice}
      onValueChange={(value) => onChange(value as OverrideChoice)}
    >
      <SelectTrigger className="w-60" aria-label={label}>
        <SelectValue>{overrideChoiceLabel(choice, globalValue)}</SelectValue>
      </SelectTrigger>
      <SelectPopup align="end" alignItemWithTrigger={false}>
        {OVERRIDE_CHOICES.map((option) => (
          <SelectItem hideIndicator key={option} value={option}>
            {overrideChoiceLabel(option, globalValue)}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

/** Settings that follow the global choice unless this project says otherwise. */
export function ProjectOverrideSettings({
  projectId,
  environmentId,
}: {
  projectId: ProjectId;
  environmentId?: EnvironmentId | undefined;
}) {
  if (environmentId !== undefined && !isPrimaryEnvironment(environmentId)) {
    return (
      <RemoteProjectOverrideSettings
        key={`${environmentId}:${projectId}`}
        environmentId={environmentId}
        projectId={projectId}
      />
    );
  }
  return <PrimaryProjectOverrideSettings projectId={projectId} />;
}

function PrimaryProjectOverrideSettings({ projectId }: { projectId: ProjectId }) {
  const settings = useSettings();
  const { updateSettings } = useUpdateSettings();
  const policy = useServerConfig()?.managedPolicy;
  return (
    <OverrideRows
      projectId={projectId}
      settings={settings}
      policy={policy}
      update={updateSettings}
    />
  );
}

function RemoteProjectOverrideSettings({
  environmentId,
  projectId,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
}) {
  const queryClient = useQueryClient();
  const options = serverConfigQueryOptions(environmentId);
  const connection = useSyncExternalStore(
    onEnvironmentApiRegistryEvent,
    () => environmentConfig(environmentId),
    () => null,
  );
  const config = useQuery(options);
  const save = useMutation({
    mutationFn: async (patch: ServerSettingsPatch) => {
      const api = await environmentApi(environmentId);
      return api.server.updateSettings(patch);
    },
    onSuccess(settings) {
      queryClient.setQueryData(options.queryKey, (previous) =>
        previous ? { ...previous, settings } : previous,
      );
    },
  });

  // The registry reflects remote restarts. Invalidate the settings snapshot alongside it.
  useEffect(() => {
    if (connection)
      void queryClient.invalidateQueries({
        queryKey: serverQueryKeys.config(environmentId),
        exact: true,
      });
  }, [connection, environmentId, queryClient]);

  if (!config.data) {
    return config.isError ? (
      <p role="alert" className="text-sm text-destructive">
        Could not load settings for this project’s environment.
      </p>
    ) : (
      <p role="status" className="text-sm text-muted-foreground">
        Loading settings for this project’s environment…
      </p>
    );
  }

  return (
    <>
      <OverrideRows
        projectId={projectId}
        settings={config.data.settings}
        policy={connection ? connection.managedPolicy : config.data.managedPolicy}
        pending={save.isPending}
        update={save.mutate}
      />
      {save.isError ? (
        <p role="alert" className="text-sm text-destructive">
          {save.error instanceof Error ? save.error.message : "Could not save project settings."}
        </p>
      ) : null}
    </>
  );
}

function OverrideRows({
  projectId,
  settings,
  policy,
  pending = false,
  update,
}: {
  projectId: ProjectId;
  settings: Pick<
    ServerSettings,
    | "defaultAutoPull"
    | "enableAgentBrowserAccess"
    | "projectAutoPullOverrides"
    | "projectAgentBrowserAccessOverrides"
  >;
  policy: ManagedPolicySummary | undefined;
  pending?: boolean;
  update: (patch: ServerSettingsPatch) => void;
}) {
  const pullPolicy = policyForLockedSetting(policy, "defaultAutoPull");
  const browserPolicy = policyForLockedSetting(policy, "enableAgentBrowserAccess");
  return (
    <SettingsSection
      title="This project"
      description="Choose a different answer for this project only. Everything else follows the global setting."
    >
      <SettingsRow
        title="Pull automatically"
        managedPolicy={pullPolicy}
        description="Bring in new commits from the remote for this project's branches."
        control={
          <OverrideSelect
            label="Pull automatically in this project"
            choice={
              pullPolicy
                ? "inherit"
                : overrideChoiceOf(settings.projectAutoPullOverrides[projectId])
            }
            disabled={pending || Boolean(pullPolicy)}
            globalValue={settings.defaultAutoPull}
            onChange={(choice) =>
              update({
                projectAutoPullOverrides: { [projectId]: overridePatchValue(choice) },
              })
            }
          />
        }
      />
      <SettingsRow
        title="Let agents use the browser"
        managedPolicy={browserPolicy}
        description="Allow or block agents from using a Tabs browser tab in this project."
        control={
          <OverrideSelect
            label="Agent browser access in this project"
            choice={
              browserPolicy
                ? "inherit"
                : overrideChoiceOf(settings.projectAgentBrowserAccessOverrides[projectId])
            }
            disabled={pending || Boolean(browserPolicy)}
            globalValue={settings.enableAgentBrowserAccess}
            onChange={(choice) =>
              update({
                projectAgentBrowserAccessOverrides: { [projectId]: overridePatchValue(choice) },
              })
            }
          />
        }
      />
    </SettingsSection>
  );
}

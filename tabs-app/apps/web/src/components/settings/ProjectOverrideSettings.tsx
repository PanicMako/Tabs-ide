import {
  isProviderTextGenerationCapable,
  type EnvironmentId,
  type ManagedPolicySummary,
  type ProjectId,
  type ProjectSettingsOverrides,
  type ServerProvider,
  type ServerSettings,
  type ServerSettingsPatch,
} from "@tabs/contracts";
import { createModelSelection } from "@tabs/shared/model";
import {
  clearProjectSettingsOverrides,
  resolveProjectSettings,
} from "@tabs/shared/projectSettings";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, useSyncExternalStore } from "react";
import {
  environmentApi,
  environmentConfig,
  isPrimaryEnvironment,
  onEnvironmentApiRegistryEvent,
} from "~/connection/environmentApiRegistry";
import { serverConfigQueryOptions, serverQueryKeys } from "~/lib/serverReactQuery";
import { useT } from "~/i18n/I18nProvider";
import { getAppModelOptions } from "~/modelSelection";
import {
  applyProviderInstanceSettings,
  deriveProviderInstanceEntries,
  sortProviderInstanceEntries,
} from "~/providerInstances";
import { policyForLockedSetting } from "~/state/managedPolicy";
import { useServerConfig, useSettingsPersistence } from "~/state/settings";
import { useSettings, useUpdateSettings } from "~/hooks/useSettings";
import { SettingsProviderModelPicker } from "../chat/SettingsProviderModelPicker";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { SettingsRow, SettingsSection } from "./SettingsLayout";
import {
  OVERRIDE_CHOICES,
  overrideChoiceLabel,
  overrideChoiceOf,
  overridePatchValue,
  type OverrideChoice,
} from "./projectOverrides.logic";

const NO_PROVIDERS: ReadonlyArray<ServerProvider> = [];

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
  return <PrimaryProjectOverrideSettings key={projectId} projectId={projectId} />;
}

function PrimaryProjectOverrideSettings({ projectId }: { projectId: ProjectId }) {
  const settings = useSettings();
  const { updateSettings } = useUpdateSettings();
  const config = useServerConfig();
  const { status } = useSettingsPersistence();
  return (
    <OverrideRows
      projectId={projectId}
      settings={settings}
      policy={config?.managedPolicy}
      providers={config?.providers ?? NO_PROVIDERS}
      pending={status === "saving"}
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
        providers={connection?.providers ?? config.data.providers ?? NO_PROVIDERS}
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
  providers,
  pending = false,
  update,
}: {
  projectId: ProjectId;
  settings: ServerSettings;
  providers: ReadonlyArray<ServerProvider>;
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
      {settings.reviewGuidesEnabled ? (
        <ProjectReviewGuideSettings
          projectId={projectId}
          settings={settings}
          providers={providers}
          pending={pending}
          update={update}
        />
      ) : null}
    </SettingsSection>
  );
}

function ProjectReviewGuideSettings({
  projectId,
  settings,
  providers,
  pending,
  update,
}: {
  projectId: ProjectId;
  settings: ServerSettings;
  providers: ReadonlyArray<ServerProvider>;
  pending: boolean;
  update: (patch: ServerSettingsPatch) => void;
}) {
  const t = useT();
  const appSettings = useSettings();
  const { settings: effective, sources, overrides } = resolveProjectSettings(settings, projectId);
  const selection = effective.reviewGuideModelSelection ?? effective.textGenerationModelSelection;
  const entries = sortProviderInstanceEntries(
    applyProviderInstanceSettings(
      deriveProviderInstanceEntries(
        providers.filter(
          (provider) =>
            isProviderTextGenerationCapable(provider) &&
            !Object.hasOwn(settings.textGenerators, provider.instanceId),
        ),
      ),
      settings,
    ),
  );
  const modelSettings = { ...appSettings, ...settings };
  const modelOptions = new Map(
    entries.map(({ instanceId }) => [
      instanceId,
      getAppModelOptions(
        modelSettings,
        providers,
        instanceId,
        selection?.instanceId === instanceId ? selection.model : undefined,
      ),
    ]),
  );
  const firstSelectableEntry = entries.find(
    (entry) =>
      entry.enabled && entry.isAvailable && (modelOptions.get(entry.instanceId)?.length ?? 0) > 0,
  );
  const activeInstanceId = selection?.instanceId ?? firstSelectableEntry?.instanceId;

  const [instructions, setInstructions] = useState(effective.reviewGuideInstructions);
  useEffect(() => {
    setInstructions(effective.reviewGuideInstructions);
  }, [effective.reviewGuideInstructions, overrides.reviewGuideInstructions]);

  const saveOverrides = (entry: ProjectSettingsOverrides | null) =>
    update({ projectSettingsOverrides: { [projectId]: entry } });
  const trimmedInstructions = instructions.trim();
  const modelLabel = t("Review guide model");
  const instructionsLabel = t("Review guide instructions");

  return (
    <>
      <SettingsRow
        title={modelLabel}
        description={
          sources.reviewGuideModelSelection === "environment"
            ? t("Follows the environment's review guide model.")
            : effective.reviewGuideModelSelection === null
              ? t("Uses this project's text generation model.")
              : t("Uses a dedicated model for this project.")
        }
        control={
          <div className="flex flex-wrap items-center justify-end gap-2">
            {activeInstanceId !== undefined ? (
              <SettingsProviderModelPicker
                activeInstanceId={activeInstanceId}
                model={selection?.model ?? ""}
                instanceEntries={entries}
                modelOptionsByInstance={modelOptions}
                disabled={pending || firstSelectableEntry === undefined}
                triggerAriaLabel={
                  selection
                    ? t("Review guide model, {model}", { model: selection.model })
                    : modelLabel
                }
                {...(selection ? {} : { triggerLabel: t("Choose a model") })}
                onInstanceModelChange={(instanceId, model) =>
                  saveOverrides({
                    ...overrides,
                    reviewGuideModelSelection: createModelSelection(
                      instanceId,
                      model,
                      selection?.instanceId === instanceId && selection.model === model
                        ? selection.options
                        : undefined,
                    ),
                  })
                }
              />
            ) : null}
            {overrides.reviewGuideModelSelection !== null ? (
              <Button
                size="sm"
                variant="outline"
                disabled={pending}
                onClick={() => saveOverrides({ ...overrides, reviewGuideModelSelection: null })}
              >
                {t("Use text generation model")}
              </Button>
            ) : null}
            {overrides.reviewGuideModelSelection !== undefined ? (
              <Button
                size="sm"
                variant="ghost"
                disabled={pending}
                onClick={() =>
                  saveOverrides(
                    clearProjectSettingsOverrides(settings, projectId, [
                      "reviewGuideModelSelection",
                    ]),
                  )
                }
              >
                {t("Use environment model")}
              </Button>
            ) : null}
          </div>
        }
      />
      <SettingsRow
        title={instructionsLabel}
        description={
          overrides.reviewGuideInstructions === undefined
            ? t("Follows the environment's review guide instructions.")
            : overrides.reviewGuideInstructions === ""
              ? t("Review guides for this project use no additional instructions.")
              : t("Applies these instructions to review guides for this project.")
        }
      >
        <div className="mt-3 max-w-xl space-y-2">
          <Textarea
            rows={3}
            aria-label={instructionsLabel}
            value={instructions}
            disabled={pending}
            onChange={(event) => setInstructions(event.target.value)}
          />
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={pending || trimmedInstructions === effective.reviewGuideInstructions}
              onClick={() =>
                saveOverrides({ ...overrides, reviewGuideInstructions: trimmedInstructions })
              }
            >
              {t("Save instructions")}
            </Button>
            {overrides.reviewGuideInstructions !== "" ? (
              <Button
                size="sm"
                variant="ghost"
                disabled={pending}
                onClick={() => saveOverrides({ ...overrides, reviewGuideInstructions: "" })}
              >
                {t("Use no instructions")}
              </Button>
            ) : null}
            {overrides.reviewGuideInstructions !== undefined ? (
              <Button
                size="sm"
                variant="ghost"
                disabled={pending}
                onClick={() =>
                  saveOverrides(
                    clearProjectSettingsOverrides(settings, projectId, ["reviewGuideInstructions"]),
                  )
                }
              >
                {t("Use environment instructions")}
              </Button>
            ) : null}
          </div>
        </div>
      </SettingsRow>
    </>
  );
}

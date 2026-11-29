import { useEffect, useMemo, useState } from "react";
import type { ServerProvider } from "@tabs/contracts";
import { createModelSelection } from "@tabs/shared/model";
import { useSettings, useUpdateSettings } from "~/hooks/useSettings";
import { useT } from "~/i18n/I18nProvider";
import { useServerConfig } from "~/state/settings";
import { getCustomModelOptionsByInstance } from "~/modelSelection";
import { useTextGenerationTargets } from "~/textGenerators";
import {
  applyProviderInstanceSettings,
  deriveProviderInstanceEntries,
  sortProviderInstanceEntries,
} from "~/providerInstances";
import { SettingsProviderModelPicker } from "../chat/SettingsProviderModelPicker";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { SettingResetButton, SettingsRow, SettingsSection } from "./SettingsLayout";
import { WRITING_STYLE_LABELS, type WritingStyleMode } from "./flowSettings.logic";

const NO_PROVIDERS: ReadonlyArray<ServerProvider> = [];

/** How commit messages and pull request text are written, and by which model. */
export function SourceControlWritingSettings() {
  const t = useT();
  const settings = useSettings();
  const { updateSettings } = useUpdateSettings();
  const serverProviders = useServerConfig()?.providers ?? NO_PROVIDERS;
  const style = settings.sourceControlWritingStyle;
  const [instructions, setInstructions] = useState(style.customInstructions);
  useEffect(() => setInstructions(style.customInstructions), [style.customInstructions]);

  const writer =
    settings.sourceControlWriterModelSelection ?? settings.textGenerationModelSelection;
  const reviewGuideModel =
    settings.reviewGuideModelSelection ?? settings.textGenerationModelSelection;
  const targets = useTextGenerationTargets({
    settings,
    providers: serverProviders,
    selections: [writer, reviewGuideModel],
  });
  const entries = targets.entries;
  const optionsByInstance = useMemo(
    () =>
      getCustomModelOptionsByInstance(
        settings,
        targets.providers,
        writer?.instanceId ?? null,
        writer?.model ?? null,
      ),
    [settings, targets.providers, writer?.instanceId, writer?.model],
  );
  const reviewGuideOptionsByInstance = useMemo(
    () =>
      getCustomModelOptionsByInstance(
        settings,
        targets.providers,
        reviewGuideModel?.instanceId ?? null,
        reviewGuideModel?.model ?? null,
      ),
    [settings, targets.providers, reviewGuideModel?.instanceId, reviewGuideModel?.model],
  );
  const setStyle = (patch: Partial<typeof style>) =>
    updateSettings({ sourceControlWritingStyle: { ...style, ...patch } });

  return (
    <SettingsSection
      title={t("Commit and pull request writing")}
      description={t(
        "How Tabs words commit messages and pull request descriptions, and which model writes them.",
      )}
    >
      <SettingsRow
        title={t("Writing style")}
        description={t(WRITING_STYLE_LABELS[style.mode].hint)}
        control={
          <Select
            value={style.mode}
            onValueChange={(value) => setStyle({ mode: value as WritingStyleMode })}
          >
            <SelectTrigger className="w-52" aria-label={t("Writing style")}>
              <SelectValue>{t(WRITING_STYLE_LABELS[style.mode].label)}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {(Object.keys(WRITING_STYLE_LABELS) as WritingStyleMode[]).map((mode) => (
                <SelectItem hideIndicator key={mode} value={mode}>
                  {t(WRITING_STYLE_LABELS[mode].label)}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
      {style.mode === "custom" ? (
        <SettingsRow
          title={t("Writing instructions")}
          description={t("Followed for every commit message and pull request.")}
          control={
            <Textarea
              className="w-full sm:w-80"
              rows={3}
              aria-label={t("Writing instructions")}
              value={instructions}
              onChange={(event) => setInstructions(event.target.value)}
              onBlur={() => {
                if (instructions.trim() !== style.customInstructions) {
                  setStyle({ customInstructions: instructions.trim() });
                }
              }}
            />
          }
        />
      ) : null}
      <SettingsRow
        title={t("Follow pull request templates")}
        description={t(
          "When the repository has a pull request template, fill it in instead of writing free text.",
        )}
        control={
          <Switch
            checked={style.followChangeRequestTemplates}
            onCheckedChange={(checked) =>
              setStyle({ followChangeRequestTemplates: Boolean(checked) })
            }
            aria-label={t("Follow pull request templates")}
          />
        }
      />
      <SettingsRow
        title={t("Writer model")}
        description={
          settings.sourceControlWriterModelSelection
            ? t("A model chosen just for commits and pull requests.")
            : t(
                "Uses the text generation model from General. Pick one here to use a different model for commits and pull requests.",
              )
        }
        resetAction={
          settings.sourceControlWriterModelSelection ? (
            <SettingResetButton
              label={t("writer model")}
              onClick={() => updateSettings({ sourceControlWriterModelSelection: null })}
            />
          ) : null
        }
        control={
          writer ? (
            <SettingsProviderModelPicker
              activeInstanceId={writer.instanceId}
              model={writer.model}
              instanceEntries={entries}
              modelOptionsByInstance={optionsByInstance}
              triggerVariant="outline"
              triggerClassName="min-w-0 max-w-none shrink-0"
              onInstanceModelChange={(instanceId, model) =>
                updateSettings({
                  sourceControlWriterModelSelection: createModelSelection(instanceId, model),
                })
              }
            />
          ) : null
        }
      />
      <SettingsRow
        title={t("Pull request review guides")}
        description={t("Allow Tabs to generate a guide for reviewing pull requests.")}
        control={
          <Switch
            checked={settings.reviewGuidesEnabled}
            onCheckedChange={(checked) => updateSettings({ reviewGuidesEnabled: Boolean(checked) })}
            aria-label={t("Pull request review guides")}
          />
        }
      />
      {settings.reviewGuidesEnabled ? (
        <>
          <SettingsRow
            title={t("Review guide model")}
            description={t(
              "Uses the text generation model from General unless you choose a different model here.",
            )}
            resetAction={
              settings.reviewGuideModelSelection ? (
                <SettingResetButton
                  label={t("review guide model")}
                  onClick={() => updateSettings({ reviewGuideModelSelection: null })}
                />
              ) : null
            }
            control={
              reviewGuideModel ? (
                <SettingsProviderModelPicker
                  activeInstanceId={reviewGuideModel.instanceId}
                  model={reviewGuideModel.model}
                  instanceEntries={entries}
                  modelOptionsByInstance={reviewGuideOptionsByInstance}
                  triggerVariant="outline"
                  triggerClassName="min-w-0 max-w-none shrink-0"
                  onInstanceModelChange={(instanceId, model) =>
                    updateSettings({
                      reviewGuideModelSelection: createModelSelection(instanceId, model),
                    })
                  }
                />
              ) : null
            }
          />
          <SettingsRow
            title={t("Review guide instructions")}
            description={t("Extra guidance followed when Tabs writes a pull request review guide.")}
            control={
              <Textarea
                className="w-full sm:w-80"
                rows={3}
                aria-label={t("Review guide instructions")}
                value={settings.reviewGuideInstructions}
                onChange={(event) =>
                  updateSettings({ reviewGuideInstructions: event.target.value })
                }
              />
            }
          />
        </>
      ) : null}
    </SettingsSection>
  );
}

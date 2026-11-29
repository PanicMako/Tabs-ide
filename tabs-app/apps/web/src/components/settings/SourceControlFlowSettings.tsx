import { useServerConfig } from "~/state/settings";
import { policyForLockedSetting } from "~/state/managedPolicy";
import { Duration } from "effect";
import type { PullRequestMergeMethod } from "@tabs/contracts";
import { DEFAULT_UNIFIED_SETTINGS } from "@tabs/contracts/settings";
import { useSettings, useUpdateSettings } from "~/hooks/useSettings";
import { useT } from "~/i18n/I18nProvider";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { SettingResetButton, SettingsRow, SettingsSection } from "./SettingsLayout";
import {
  MERGE_METHOD_LABELS,
  fetchIntervalChoices,
  mergeMethodChoice,
  mergeMethodFromChoice,
  type MergeMethodChoice,
} from "./flowSettings.logic";

/** How Tabs keeps branches current and how it merges pull requests. */
export function SourceControlFlowSettings() {
  const t = useT();
  const settings = useSettings();
  const pullPolicy = policyForLockedSetting(useServerConfig()?.managedPolicy, "defaultAutoPull");
  const { updateSettings } = useUpdateSettings();
  const intervalMs = Duration.toMillis(settings.automaticGitFetchInterval);
  const formatFetchInterval = (ms: number) => {
    if (ms < 60_000) return t("Every {count} seconds", { count: Math.round(ms / 1000) });
    const minutes = Math.round(ms / 60_000);
    return minutes === 1 ? t("Every minute") : t("Every {count} minutes", { count: minutes });
  };

  return (
    <SettingsSection
      title={t("Keeping branches current")}
      description={t(
        "How often Tabs checks for new commits, and how it merges your pull requests.",
      )}
    >
      <SettingsRow
        title={t("Pull automatically")}
        managedPolicy={pullPolicy}
        description={t(
          "When a branch has new commits on the remote and nothing local in the way, bring them in for you.",
        )}
        resetAction={
          settings.defaultAutoPull !== DEFAULT_UNIFIED_SETTINGS.defaultAutoPull ? (
            <SettingResetButton
              label={t("pull automatically")}
              onClick={() =>
                updateSettings({ defaultAutoPull: DEFAULT_UNIFIED_SETTINGS.defaultAutoPull })
              }
            />
          ) : null
        }
        control={
          <Switch
            disabled={Boolean(pullPolicy)}
            checked={settings.defaultAutoPull}
            onCheckedChange={(checked) => updateSettings({ defaultAutoPull: Boolean(checked) })}
            aria-label={t("Pull automatically")}
          />
        }
      />
      <SettingsRow
        title={t("Check for new commits")}
        description={t("How often Tabs fetches from the remote in the background.")}
        control={
          <Select
            value={String(intervalMs)}
            onValueChange={(value) =>
              updateSettings({ automaticGitFetchInterval: Duration.millis(Number(value)) })
            }
          >
            <SelectTrigger className="w-44" aria-label={t("Fetch interval")}>
              <SelectValue>{formatFetchInterval(intervalMs)}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {fetchIntervalChoices(intervalMs).map((ms) => (
                <SelectItem hideIndicator key={ms} value={String(ms)}>
                  {formatFetchInterval(ms)}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
      <SettingsRow
        title={t("Merge pull requests with")}
        description={t(
          "The method used when you merge from Tabs. Choose Ask each time to pick on every merge.",
        )}
        control={
          <Select
            value={mergeMethodChoice(settings.pullRequestMergeMethod)}
            onValueChange={(value) =>
              updateSettings({
                pullRequestMergeMethod: mergeMethodFromChoice(value as MergeMethodChoice),
              })
            }
          >
            <SelectTrigger className="w-44" aria-label={t("Merge method")}>
              <SelectValue>
                {t(MERGE_METHOD_LABELS[mergeMethodChoice(settings.pullRequestMergeMethod)])}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {(Object.keys(MERGE_METHOD_LABELS) as MergeMethodChoice[]).map((choice) => (
                <SelectItem hideIndicator key={choice} value={choice}>
                  {t(MERGE_METHOD_LABELS[choice])}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
      <SettingsRow
        title={t("Leave out agent credits")}
        description={t(
          "Remove the agent's co-author line from the commit message when a pull request is merged.",
        )}
        resetAction={
          settings.removeAgentCreditsOnMerge !==
          DEFAULT_UNIFIED_SETTINGS.removeAgentCreditsOnMerge ? (
            <SettingResetButton
              label={t("agent credits")}
              onClick={() =>
                updateSettings({
                  removeAgentCreditsOnMerge: DEFAULT_UNIFIED_SETTINGS.removeAgentCreditsOnMerge,
                })
              }
            />
          ) : null
        }
        control={
          <Switch
            checked={settings.removeAgentCreditsOnMerge}
            onCheckedChange={(checked) =>
              updateSettings({ removeAgentCreditsOnMerge: Boolean(checked) })
            }
            aria-label={t("Remove agent credits when merging")}
          />
        }
      />
    </SettingsSection>
  );
}

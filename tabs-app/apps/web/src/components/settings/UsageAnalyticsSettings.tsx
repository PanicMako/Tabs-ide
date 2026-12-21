import { useId, useState } from "react";
import { useUpdateSettings } from "../../hooks/useSettings";
import { useT } from "../../i18n/I18nProvider";
import { useServerConfig } from "../../state/settings";
import { Switch } from "../ui/switch";
import { SettingsRow, SettingsSection } from "./SettingsLayout";

export function UsageAnalyticsSettings() {
  const t = useT();
  const descriptionId = useId();
  const serverConfig = useServerConfig();
  const enabled = serverConfig?.settings?.enableUsageAnalytics;
  const policy =
    serverConfig?.managedPolicy?.limits?.telemetry === false
      ? serverConfig.managedPolicy
      : undefined;
  const { updateSettings } = useUpdateSettings();
  const [status, setStatus] = useState<"idle" | "saving" | "saved" | "failed">("idle");
  const saving = status === "saving";
  const disabled = saving || enabled === undefined || !!policy;
  const title = t("Share basic usage analytics");

  async function changeEnabled(checked: boolean) {
    if (disabled) return;
    setStatus("saving");
    try {
      const saved = await updateSettings({ enableUsageAnalytics: checked });
      setStatus(saved ? "saved" : "failed");
    } catch {
      setStatus("failed");
    }
  }

  return (
    <SettingsSection
      title={t("Privacy")}
      description={
        <span id={descriptionId}>
          {policy
            ? t("Your organization has disabled usage analytics for this workspace server.")
            : t(
                "Tabs uses PostHog to count active installations each day. It sends a random installation ID, OS, architecture, app version and app type. Analytics exclude names, provider logins, model settings, prompts, code and session recordings.",
              )}
        </span>
      }
    >
      <SettingsRow
        searchId="usage-analytics"
        title={title}
        managedPolicy={policy}
        description={
          policy
            ? ""
            : t(
                "On by default when configured. Changes apply to this workspace server without a restart.",
              )
        }
        status={
          policy || status === "idle" ? null : status === "failed" ? (
            <span role="alert" className="text-destructive">
              {t("Could not save analytics preference. Try again.")}
            </span>
          ) : (
            <span role="status">
              {saving ? t("Saving analytics preference…") : t("Analytics preference saved.")}
            </span>
          )
        }
        control={
          <Switch
            checked={!policy && enabled === true}
            onCheckedChange={changeEnabled}
            disabled={disabled}
            aria-label={title}
            aria-describedby={descriptionId}
            aria-busy={saving}
          />
        }
      />
    </SettingsSection>
  );
}

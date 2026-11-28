import {
  DEFAULT_UNIFIED_SETTINGS,
  ScreenReaderAnnouncements,
  ToolCallVisibility,
} from "@tabs/contracts/settings";
import { useSettings, useUpdateSettings } from "~/hooks/useSettings";
import { useT } from "~/i18n/I18nProvider";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SimpleSelect } from "../ui/simple-select";
import { isMacPlatform } from "~/lib/utils";
import { Switch } from "../ui/switch";
import { SettingResetButton, SettingsRow, SettingsSection } from "./SettingsLayout";

const toolCallVisibilityLabels = {
  showAll: "Show all",
  hideSuccessful: "Hide successful",
  hideAll: "Hide all",
  zen: "Zen",
} satisfies Record<ToolCallVisibility, string>;

const announcementLabels = {
  status: "Status only",
  messages: "Status and messages",
  everything: "Everything",
} satisfies Record<ScreenReaderAnnouncements, string>;

export function ComposerFormattingSettings() {
  const t = useT();
  const {
    composerRichTextEnabled: enabled,
    showSkillsInSlashMenu: showSkills,
    sendShortcut,
    toolCallVisibility,
    screenReaderAnnouncements: announcements,
    screenReaderWindowTitle: titleAnnouncesStatus,
  } = useSettings();
  const { updateSettings } = useUpdateSettings();
  const modifier =
    typeof navigator !== "undefined" && isMacPlatform(navigator.platform) ? "Cmd" : "Ctrl";
  return (
    <SettingsSection
      title={t("Message box")}
      description={t("Choose how you format messages, find skills, and hear thread status.")}
    >
      <SettingsRow
        title={t("Formatting shortcuts")}
        description={t(
          "Cmd/Ctrl+B makes the selection bold, Cmd/Ctrl+I italic and Cmd/Ctrl+E inline code. Press it again on formatted text to take the formatting off.",
        )}
        resetAction={
          enabled !== DEFAULT_UNIFIED_SETTINGS.composerRichTextEnabled ? (
            <SettingResetButton
              label={t("formatting shortcuts")}
              onClick={() =>
                updateSettings({
                  composerRichTextEnabled: DEFAULT_UNIFIED_SETTINGS.composerRichTextEnabled,
                })
              }
            />
          ) : null
        }
        control={
          <Switch
            checked={enabled}
            onCheckedChange={(checked) =>
              updateSettings({ composerRichTextEnabled: Boolean(checked) })
            }
            aria-label={t("Formatting shortcuts in the message box")}
          />
        }
      />
      <SettingsRow
        title={t("Send shortcut")}
        description={t("Choose when Enter sends a message or starts a new line.")}
        resetAction={
          sendShortcut !== DEFAULT_UNIFIED_SETTINGS.sendShortcut ? (
            <SettingResetButton
              label={t("Send shortcut")}
              onClick={() =>
                updateSettings({ sendShortcut: DEFAULT_UNIFIED_SETTINGS.sendShortcut })
              }
            />
          ) : null
        }
        control={
          <SimpleSelect
            aria-label={t("Send shortcut")}
            value={sendShortcut}
            options={[
              { value: "enter", label: t("Enter") },
              {
                value: "mod-enter-multiline",
                label: t("{modifier}+Enter for multiline messages", { modifier }),
              },
              { value: "mod-enter", label: t("{modifier}+Enter always", { modifier }) },
            ]}
            onValueChange={(value) => {
              if (value === "enter" || value === "mod-enter" || value === "mod-enter-multiline") {
                updateSettings({ sendShortcut: value });
              }
            }}
          />
        }
      />
      <SettingsRow
        title={t("Show skills in the slash menu")}
        description={t(
          "Type / to search commands and skills together. You can always use $ to search skills.",
        )}
        resetAction={
          showSkills !== DEFAULT_UNIFIED_SETTINGS.showSkillsInSlashMenu ? (
            <SettingResetButton
              label={t("skills in the slash menu")}
              onClick={() =>
                updateSettings({
                  showSkillsInSlashMenu: DEFAULT_UNIFIED_SETTINGS.showSkillsInSlashMenu,
                })
              }
            />
          ) : null
        }
        control={
          <Switch
            aria-label={t("Show skills in the slash menu")}
            checked={showSkills}
            onCheckedChange={(checked) =>
              updateSettings({ showSkillsInSlashMenu: Boolean(checked) })
            }
          />
        }
      />
      <SettingsRow
        title={t("Tool calls in chat")}
        description={t(
          "Hide successful calls, hide all routine calls, or choose Zen to keep the latest assistant message in each turn.",
        )}
        control={
          <Select
            value={toolCallVisibility}
            onValueChange={(value) => {
              const selected = ToolCallVisibility.literals.find((entry) => entry === value);
              if (selected) updateSettings({ toolCallVisibility: selected });
            }}
          >
            <SelectTrigger aria-label={t("Tool calls in chat")}>
              <SelectValue>{t(toolCallVisibilityLabels[toolCallVisibility])}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end">
              {ToolCallVisibility.literals.map((value) => (
                <SelectItem key={value} value={value}>
                  {t(toolCallVisibilityLabels[value])}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
      <SettingsRow
        title={t("Screen reader announcements")}
        description={t(
          "Hear turn status, intermediate replies, or the latest tool step in the open thread.",
        )}
        control={
          <Select
            value={announcements}
            onValueChange={(value) => {
              const selected = ScreenReaderAnnouncements.literals.find((entry) => entry === value);
              if (selected) updateSettings({ screenReaderAnnouncements: selected });
            }}
          >
            <SelectTrigger aria-label={t("Screen reader announcements")}>
              <SelectValue>{t(announcementLabels[announcements])}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end">
              {ScreenReaderAnnouncements.literals.map((value) => (
                <SelectItem key={value} value={value}>
                  {t(announcementLabels[value])}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
      <SettingsRow
        title={t("Thread status in window title")}
        description={t(
          "Put the open thread’s activity before its name so a screen reader can announce it when you switch windows.",
        )}
        control={
          <Switch
            aria-label={t("Thread status in window title")}
            checked={titleAnnouncesStatus}
            onCheckedChange={(checked) => updateSettings({ screenReaderWindowTitle: checked })}
          />
        }
      />
    </SettingsSection>
  );
}

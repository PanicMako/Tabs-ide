import {
  DEFAULT_UNIFIED_SETTINGS,
  ScreenReaderAnnouncements,
  ToolCallVisibility,
} from "@tabs/contracts/settings";
import { useSettings, useUpdateSettings } from "~/hooks/useSettings";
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
      title="Message box"
      description="Choose how you format messages, find skills, and hear thread status."
    >
      <SettingsRow
        title="Formatting shortcuts"
        description="Cmd/Ctrl+B makes the selection bold, Cmd/Ctrl+I italic and Cmd/Ctrl+E inline code. Press it again on formatted text to take the formatting off."
        resetAction={
          enabled !== DEFAULT_UNIFIED_SETTINGS.composerRichTextEnabled ? (
            <SettingResetButton
              label="formatting shortcuts"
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
            aria-label="Formatting shortcuts in the message box"
          />
        }
      />
      <SettingsRow
        title="Send shortcut"
        description="Choose when Enter sends a message or starts a new line."
        resetAction={
          sendShortcut !== DEFAULT_UNIFIED_SETTINGS.sendShortcut ? (
            <SettingResetButton
              label="Send shortcut"
              onClick={() =>
                updateSettings({ sendShortcut: DEFAULT_UNIFIED_SETTINGS.sendShortcut })
              }
            />
          ) : null
        }
        control={
          <SimpleSelect
            aria-label="Send shortcut"
            value={sendShortcut}
            options={[
              { value: "enter", label: "Enter" },
              { value: "mod-enter-multiline", label: `${modifier}+Enter for multiline messages` },
              { value: "mod-enter", label: `${modifier}+Enter always` },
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
        title="Show skills in the slash menu"
        description="Type / to search commands and skills together. You can always use $ to search skills."
        resetAction={
          showSkills !== DEFAULT_UNIFIED_SETTINGS.showSkillsInSlashMenu ? (
            <SettingResetButton
              label="skills in the slash menu"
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
            aria-label="Show skills in the slash menu"
            checked={showSkills}
            onCheckedChange={(checked) =>
              updateSettings({ showSkillsInSlashMenu: Boolean(checked) })
            }
          />
        }
      />
      <SettingsRow
        title="Tool calls in chat"
        description="Hide successful calls, hide all routine calls, or choose Zen to keep the latest assistant message in each turn."
        control={
          <Select
            value={toolCallVisibility}
            onValueChange={(value) => {
              const selected = ToolCallVisibility.literals.find((entry) => entry === value);
              if (selected) updateSettings({ toolCallVisibility: selected });
            }}
          >
            <SelectTrigger aria-label="Tool calls in chat">
              <SelectValue>{toolCallVisibilityLabels[toolCallVisibility]}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end">
              {ToolCallVisibility.literals.map((value) => (
                <SelectItem key={value} value={value}>
                  {toolCallVisibilityLabels[value]}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
      <SettingsRow
        title="Screen reader announcements"
        description="Hear turn status, intermediate replies, or the latest tool step in the open thread."
        control={
          <Select
            value={announcements}
            onValueChange={(value) => {
              const selected = ScreenReaderAnnouncements.literals.find((entry) => entry === value);
              if (selected) updateSettings({ screenReaderAnnouncements: selected });
            }}
          >
            <SelectTrigger aria-label="Screen reader announcements">
              <SelectValue>{announcementLabels[announcements]}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end">
              {ScreenReaderAnnouncements.literals.map((value) => (
                <SelectItem key={value} value={value}>
                  {announcementLabels[value]}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
      <SettingsRow
        title="Thread status in window title"
        description="Put the open thread’s activity before its name so a screen reader can announce it when you switch windows."
        control={
          <Switch
            aria-label="Thread status in window title"
            checked={titleAnnouncesStatus}
            onCheckedChange={(checked) => updateSettings({ screenReaderWindowTitle: checked })}
          />
        }
      />
    </SettingsSection>
  );
}

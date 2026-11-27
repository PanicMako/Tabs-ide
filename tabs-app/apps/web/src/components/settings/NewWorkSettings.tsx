import { useServerConfig } from "~/state/settings";
import { policyForLockedSetting } from "~/state/managedPolicy";
import { useEffect, useState } from "react";
import type { RuntimeMode } from "@tabs/contracts";
import { DEFAULT_UNIFIED_SETTINGS } from "@tabs/contracts/settings";
import { useSettings, useUpdateSettings } from "~/hooks/useSettings";
import { runtimeModeConfig, runtimeModeOptions } from "../chat/runtimeModeConfig";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { SettingResetButton, SettingsRow, SettingsSection } from "./SettingsLayout";

/** What a new thread may do before it asks you, and where adding a project starts looking. */
export function NewWorkSettings() {
  const settings = useSettings();
  const runtimePolicy = policyForLockedSetting(
    useServerConfig()?.managedPolicy,
    "defaultRuntimeMode",
  );
  const { updateSettings } = useUpdateSettings();
  const [folder, setFolder] = useState(settings.addProjectBaseDirectory);
  useEffect(() => setFolder(settings.addProjectBaseDirectory), [settings.addProjectBaseDirectory]);

  return (
    <SettingsSection
      title="Starting new work"
      description="Defaults for the threads and projects you start. You can still change a thread's access from its composer."
    >
      <SettingsRow
        title="New threads can"
        managedPolicy={runtimePolicy}
        description={runtimeModeConfig[settings.defaultRuntimeMode].description}
        resetAction={
          settings.defaultRuntimeMode !== DEFAULT_UNIFIED_SETTINGS.defaultRuntimeMode ? (
            <SettingResetButton
              label="default access"
              onClick={() =>
                updateSettings({ defaultRuntimeMode: DEFAULT_UNIFIED_SETTINGS.defaultRuntimeMode })
              }
            />
          ) : null
        }
        control={
          <Select
            disabled={Boolean(runtimePolicy)}
            value={settings.defaultRuntimeMode}
            onValueChange={(value) => updateSettings({ defaultRuntimeMode: value as RuntimeMode })}
          >
            <SelectTrigger className="w-52" aria-label="Default access for new threads">
              <SelectValue>{runtimeModeConfig[settings.defaultRuntimeMode].label}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {runtimeModeOptions.map((mode) => (
                <SelectItem hideIndicator key={mode} value={mode}>
                  {runtimeModeConfig[mode].label}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
      <SettingsRow
        title="Add projects from"
        description="Choose where the project picker opens and where clones go by default."
        control={
          <Input
            className="w-80"
            aria-label="Folder the project picker opens in"
            placeholder="Default location"
            value={folder}
            onChange={(event) => setFolder(event.target.value)}
            onBlur={() => {
              if (folder.trim() !== settings.addProjectBaseDirectory) {
                updateSettings({ addProjectBaseDirectory: folder.trim() });
              }
            }}
          />
        }
      />
      <SettingsRow
        title="Clone into host folders"
        description="Suggest a destination such as github.com/owner/repo under the parent folder."
        resetAction={
          settings.ghqCloneLayout !== DEFAULT_UNIFIED_SETTINGS.ghqCloneLayout ? (
            <SettingResetButton
              label="Clone into host folders"
              onClick={() =>
                updateSettings({ ghqCloneLayout: DEFAULT_UNIFIED_SETTINGS.ghqCloneLayout })
              }
            />
          ) : null
        }
        control={
          <Switch
            aria-label="Clone into host folders"
            checked={settings.ghqCloneLayout}
            onCheckedChange={(checked) => updateSettings({ ghqCloneLayout: checked })}
          />
        }
      />
    </SettingsSection>
  );
}

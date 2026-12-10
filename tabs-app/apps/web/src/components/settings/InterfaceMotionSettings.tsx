import {
  DEFAULT_PANEL_ANIMATION_DURATION_MS,
  DEFAULT_REDUCED_MOTION_MODE,
} from "@tabs/contracts/settings";
import { useDebouncedSettingField, useSettings, useUpdateSettings } from "../../hooks/useSettings";
import { SegmentedControl } from "../ui/segmented-control";
import { MotionDurationPreview } from "./MotionDurationPreview";
import { PanelAnimationPill } from "./PanelAnimationPill";
import { SettingResetButton, SettingsRow } from "./SettingsLayout";

export function InterfaceMotionSettings() {
  const settings = useSettings();
  const { updateSettings } = useUpdateSettings();
  const panelDurationField = useDebouncedSettingField<number>({
    value: settings.panelAnimationDurationMs ?? DEFAULT_PANEL_ANIMATION_DURATION_MS,
    onPersist: (val) => updateSettings({ panelAnimationDurationMs: val }),
    delay: 300,
  });

  return (
    <>
      <SettingsRow
        searchId="panel-animations"
        title="Panel animations"
        description="How long panels take to slide open and closed. Off makes them snap."
        titleAccessory={<MotionDurationPreview durationMs={panelDurationField.value} />}
        resetAction={
          panelDurationField.value !== DEFAULT_PANEL_ANIMATION_DURATION_MS ? (
            <SettingResetButton
              label="panel animations"
              onClick={async () => {
                panelDurationField.setValue(DEFAULT_PANEL_ANIMATION_DURATION_MS);
                await panelDurationField.flush();
              }}
            />
          ) : null
        }
        control={
          <PanelAnimationPill
            value={panelDurationField.value}
            onValueChange={panelDurationField.onChange}
            onBlur={panelDurationField.onBlur}
          />
        }
      />

      <SettingsRow
        searchId="reduced-motion"
        title="Reduced motion"
        description="Control whether decorative animations and interface transitions are reduced or suppressed."
        resetAction={
          (settings.reducedMotion ?? DEFAULT_REDUCED_MOTION_MODE) !==
          DEFAULT_REDUCED_MOTION_MODE ? (
            <SettingResetButton
              label="reduced motion"
              onClick={() =>
                updateSettings({
                  reducedMotion: DEFAULT_REDUCED_MOTION_MODE,
                })
              }
            />
          ) : null
        }
        control={
          <SegmentedControl
            value={settings.reducedMotion ?? DEFAULT_REDUCED_MOTION_MODE}
            onValueChange={(val) => {
              if (val === "system" || val === "always" || val === "never") {
                updateSettings({ reducedMotion: val });
              }
            }}
            options={[
              {
                value: "system",
                label: "System",
                ariaLabel: "System (follow OS reduced motion preference)",
              },
              {
                value: "always",
                label: "Always reduce",
                ariaLabel: "Always reduce motion",
              },
              {
                value: "never",
                label: "Never reduce",
                ariaLabel: "Never reduce motion",
              },
            ]}
            aria-label="Reduced motion"
          />
        }
      />
    </>
  );
}

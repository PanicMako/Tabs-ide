import type { RuntimeMode } from "@tabs/contracts";
import { CheckIcon, ChevronDownIcon } from "lucide-react";
import { useState } from "react";

import { useT } from "~/i18n/I18nProvider";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { resolveCompatibleRuntimeMode, runtimeModeConfig } from "./runtimeModeConfig";
import "./compact-model-picker.css";
import "./composer-menu.css";

/**
 * Permissions, as one quiet control: the current access icon and name. It opens a short menu of
 * every mode, each with what it allows, and the choice closes it again.
 */
export function RuntimeModePicker(props: {
  readonly runtimeMode: RuntimeMode;
  readonly maxRuntimeMode?: RuntimeMode | undefined;
  /** Modes the selected provider offers; every mode when omitted. */
  readonly supportedRuntimeModes?: ReadonlyArray<RuntimeMode> | undefined;
  readonly onChange: (mode: RuntimeMode) => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const { modes, mode: currentMode } = resolveCompatibleRuntimeMode(
    props.runtimeMode,
    props.supportedRuntimeModes,
    props.maxRuntimeMode,
  );
  // Keep the stored access visible so the trigger always names what is in effect.
  const options = modes.includes(currentMode) ? modes : [...modes, currentMode];
  const current = runtimeModeConfig[currentMode];
  const CurrentIcon = current.icon;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            size="sm"
            variant="ghost"
            aria-label={t("Permissions")}
            aria-description={t(current.description)}
            title={t("{mode} — click to change", { mode: t(current.label) })}
            className="shrink-0 gap-1.5 px-2 text-muted-foreground hover:text-foreground [&_svg]:mx-0"
          />
        }
      >
        <CurrentIcon aria-hidden="true" className="size-4" />
        <span className="composer-runtime-label hidden text-[13px] font-medium sm:inline">
          {t(current.label)}
        </span>
        <ChevronDownIcon aria-hidden="true" className="size-3 opacity-60" />
      </PopoverTrigger>
      <PopoverPopup
        align="start"
        side="top"
        sideOffset={8}
        className="mac-popup"
        viewportClassName="!p-0"
      >
        <div role="radiogroup" aria-label={t("Permissions")} className="cm-list">
          <div role="presentation" className="cm-heading">
            {t("Access")}
          </div>
          {options.map((mode) => {
            const config = runtimeModeConfig[mode];
            const Icon = config.icon;
            const selected = mode === currentMode;
            const unavailable = !modes.includes(mode);
            return (
              <button
                key={mode}
                type="button"
                role="radio"
                aria-checked={selected}
                aria-disabled={unavailable ? true : undefined}
                className="cm-item no-drag aria-disabled:opacity-50"
                onClick={() => {
                  if (unavailable) return;
                  props.onChange(mode);
                  setOpen(false);
                }}
              >
                <Icon aria-hidden="true" className="cm-item-icon size-4" />
                <span className="cm-item-text">
                  <span className="cm-item-name">{t(config.label)}</span>
                  <span className="cm-item-support">{t(config.description)}</span>
                </span>
                {selected ? <CheckIcon aria-hidden="true" className="cm-item-check" /> : null}
              </button>
            );
          })}
        </div>
      </PopoverPopup>
    </Popover>
  );
}

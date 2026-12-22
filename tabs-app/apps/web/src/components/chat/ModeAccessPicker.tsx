import type { RuntimeMode } from "@tabs/contracts";
import { CheckIcon, ChevronDownIcon, LockKeyholeIcon } from "lucide-react";
import { useState } from "react";
import { useT } from "~/i18n/I18nProvider";
import { msg } from "~/i18n/messages";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import {
  resolveCompatibleRuntimeMode,
  runtimeModeConfig,
  permissionPresentation,
  type RuntimeModeRestrictions,
} from "./runtimeModeConfig";
import "./compact-model-picker.css";

/**
 * Build or plan, and how much the agent may do on its own, in one quiet control for narrow
 * composers (a side chat, a popped-out chat). The button shows only the current access icon and
 * whether it builds or plans; everything else is in the panel it opens.
 */
export function ModeAccessPicker(props: {
  readonly interactionMode: "default" | "plan";
  readonly onToggleInteractionMode: () => void;
  readonly planRestriction?: string | undefined;
  readonly runtimeMode: RuntimeMode;
  readonly restrictions?: RuntimeModeRestrictions;
  readonly maxRuntimeMode?: RuntimeMode | undefined;
  /** Modes the selected provider offers; every mode when omitted. */
  readonly supportedRuntimeModes?: ReadonlyArray<RuntimeMode> | undefined;
  readonly onRuntimeModeChange: (mode: RuntimeMode) => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const { modes, mode } = resolveCompatibleRuntimeMode(
    props.runtimeMode,
    props.supportedRuntimeModes,
    props.maxRuntimeMode,
  );
  const planning = props.interactionMode === "plan";
  const modeLabel = planning ? t("plans") : t("builds");
  const { message, effective } = permissionPresentation(mode, props.restrictions);
  const AccessIcon = message ? LockKeyholeIcon : runtimeModeConfig[effective].icon;
  const setPlanning = (next: boolean) => {
    if (next !== planning) props.onToggleInteractionMode();
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) props.restrictions?.onOpen?.();
        setOpen(next);
      }}
    >
      <PopoverTrigger
        render={
          <Button
            size="sm"
            variant="ghost"
            aria-label={t("Mode and access: {mode}, {access}", {
              mode: modeLabel,
              access: t(runtimeModeConfig[effective].label),
            })}
            aria-description={message ? t(message) : undefined}
            className="shrink-0 gap-1.5 px-2 text-muted-foreground/80 hover:text-foreground [&_svg]:mx-0"
          />
        }
      >
        <AccessIcon aria-hidden="true" className="size-4" />
        <span className="text-[13px] font-medium text-foreground">{modeLabel}</span>
        <ChevronDownIcon aria-hidden="true" className="size-3 opacity-60" />
      </PopoverTrigger>
      <PopoverPopup
        align="start"
        side="top"
        sideOffset={8}
        className="mode-access-popup"
        viewportClassName="!p-0"
      >
        <div className="mode-access">
          {(!props.planRestriction || planning) && (
            <div className="cmp-think-row">
              <span className="cmp-think-label">{t("Mode")}</span>
              <div role="radiogroup" aria-label={t("Mode")} className="cmp-seg">
                {[
                  { label: msg("Build"), hint: msg("Builds directly"), value: false },
                  { label: msg("Plan"), hint: msg("Plans first, then builds"), value: true },
                ].map((choice) => (
                  <button
                    key={choice.label}
                    type="button"
                    role="radio"
                    aria-checked={planning === choice.value}
                    title={t(choice.hint)}
                    className="cmp-seg-item no-drag"
                    onClick={() => setPlanning(choice.value)}
                  >
                    {t(choice.label)}
                  </button>
                ))}
              </div>
            </div>
          )}
          <div className="cmp-think-row">
            <span className="cmp-think-label">{t("Access")}</span>
            {!modes.includes(mode) ? (
              <p role="status" className="text-xs text-muted-foreground">
                {props.maxRuntimeMode !== undefined
                  ? t("Lower this thread's access to continue under the managed limit.")
                  : t("Choose a mode this account permits.")}
              </p>
            ) : null}
            <div role="radiogroup" aria-label={t("Access")} className="mode-access-list">
              {modes.map((option) => {
                const config = runtimeModeConfig[option];
                const Icon = config.icon;
                const selected = option === effective;
                const reason = permissionPresentation(option, props.restrictions).message;
                return (
                  <button
                    key={option}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    aria-disabled={reason ? true : undefined}
                    className={cn(
                      "mode-access-row no-drag",
                      reason && "cursor-default text-muted-foreground",
                    )}
                    onClick={() => {
                      if (reason) return;
                      props.onRuntimeModeChange(option);
                      setOpen(false);
                    }}
                  >
                    <Icon aria-hidden="true" className="size-4 shrink-0 opacity-80" />
                    <span className="mode-access-row-text">
                      <span className="mode-access-row-title">{t(config.label)}</span>
                      <span className="mode-access-row-hint">
                        {t(reason ?? config.description)}
                      </span>
                    </span>
                    {reason ? (
                      <LockKeyholeIcon
                        aria-hidden="true"
                        className="size-3.5 shrink-0 opacity-70"
                      />
                    ) : selected ? (
                      <CheckIcon aria-hidden="true" className="size-3.5 shrink-0" />
                    ) : null}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
}

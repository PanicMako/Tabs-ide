import type { RuntimeMode } from "@tabs/contracts";
import { CheckIcon, LockKeyholeIcon } from "lucide-react";
import { type CSSProperties, useEffect, useId, useLayoutEffect, useRef, useState } from "react";

import { useT } from "~/i18n/I18nProvider";
import { cn } from "~/lib/utils";
import { useSurfaceMotionSettings } from "~/panelAnimations";
import { Popover, PopoverPopup } from "../ui/popover";
import {
  resolveCompatibleRuntimeMode,
  runtimeModeConfig,
  permissionPresentation,
  type RuntimeModeRestrictions,
} from "./runtimeModeConfig";
import "./compact-model-picker.css";
import "./composer-menu.css";
import "./runtime-mode-picker.css";

const OPTION_WIDTH = 30;
const RAIL_PADDING = 4;
const LABEL_GAP = 6;

function availableRailWidth(root: HTMLElement): number {
  const footer = root.closest<HTMLElement>("[data-chat-composer-footer]");
  if (!footer || !root.offsetWidth) return 0;
  const rect = root.getBoundingClientRect();
  const scale = rect.width / root.offsetWidth;
  if (!scale) return 0;
  const style = getComputedStyle(footer);
  const rtl = style.direction === "rtl";
  const footerRect = footer.getBoundingClientRect();
  const padding = parseFloat(style.paddingInlineEnd) || 0;
  let width = rtl ? rect.right - footerRect.left : footerRect.right - rect.left;
  width = width / scale - padding;
  // The rail uses spare room on this row. Leave any adjacent plan or send controls in place.
  const tools = footer.querySelector(".composer-tools");
  for (const element of [root.parentElement?.nextElementSibling, tools]) {
    if (!element) continue;
    const neighbor = element.getBoundingClientRect();
    if (neighbor.width <= 0 || neighbor.top >= rect.bottom || neighbor.bottom <= rect.top) continue;
    const room = rtl ? rect.right - neighbor.right : neighbor.left - rect.left;
    width = Math.min(width, room / scale - 6);
  }
  return width;
}

function fitsRail(root: HTMLElement | null, measure: HTMLElement | null, railWidth: number) {
  return (
    root !== null && availableRailWidth(root) >= railWidth + LABEL_GAP + (measure?.offsetWidth ?? 0)
  );
}

export function RuntimeModePicker(props: {
  readonly runtimeMode: RuntimeMode;
  readonly restrictions?: RuntimeModeRestrictions;
  readonly maxRuntimeMode?: RuntimeMode | undefined;
  /** Modes the selected provider offers; every mode when omitted. */
  readonly supportedRuntimeModes?: ReadonlyArray<RuntimeMode> | undefined;
  readonly onChange: (mode: RuntimeMode) => void;
}) {
  const t = useT();
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const rail = useRef<HTMLDivElement>(null);
  const labelMeasure = useRef<HTMLSpanElement>(null);
  const [presentation, setPresentation] = useState<"inline" | "menu" | null>(null);
  const [focusedMode, setFocusedMode] = useState<RuntimeMode | null>(null);
  const [hoveredMode, setHoveredMode] = useState<RuntimeMode | null>(null);
  const { active: animate } = useSurfaceMotionSettings();
  const { modes, mode: currentMode } = resolveCompatibleRuntimeMode(
    props.runtimeMode,
    props.supportedRuntimeModes,
    props.maxRuntimeMode,
  );
  // Keep the stored access visible so the trigger always names what is in effect.
  const options = modes.includes(currentMode) ? modes : [...modes, currentMode];
  const { message, effective } = permissionPresentation(currentMode, props.restrictions);
  const current = runtimeModeConfig[effective];
  const CurrentIcon = message ? LockKeyholeIcon : current.icon;
  // Restricted options need their explanations. Let the regular menu open even when
  // the wider layout has room for an icon-only rail.
  const missingSandbox = !modes.includes(currentMode) && !modes.includes("approval-required");
  const hasLimits = !!props.restrictions?.limits.length || missingSandbox;
  const inline = presentation === "inline" && !hasLimits;
  const railWidth = options.length * OPTION_WIDTH + RAIL_PADDING;
  const previewMode = hoveredMode ?? focusedMode ?? currentMode;
  const focusMode =
    focusedMode && modes.includes(focusedMode)
      ? focusedMode
      : modes.includes(currentMode)
        ? currentMode
        : modes[0];

  useLayoutEffect(() => {
    if (inline)
      rail.current
        ?.querySelector<HTMLButtonElement>('button[tabindex="0"]')
        ?.focus({ preventScroll: true });
  }, [inline, focusMode]);

  useEffect(() => {
    const node = root.current;
    if (!inline || !node) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!node.contains(event.target as Node)) setPresentation(null);
    };
    const checkFit = () => {
      if (fitsRail(node, labelMeasure.current, railWidth)) return;
      if (node.contains(document.activeElement)) trigger.current?.focus({ preventScroll: true });
      setPresentation(null);
    };
    const observer =
      typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(checkFit);
    const footer = node.closest("[data-chat-composer-footer]");
    if (footer) observer?.observe(footer);
    const tools = footer?.querySelector(".composer-tools");
    if (tools) observer?.observe(tools);
    const essentials = node.closest(".composer-essentials");
    if (essentials) observer?.observe(essentials);
    if (labelMeasure.current) observer?.observe(labelMeasure.current);
    observer?.observe(node);
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      observer?.disconnect();
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [inline, railWidth]);

  function chooseMode(mode: RuntimeMode) {
    if (!modes.includes(mode) || permissionPresentation(mode, props.restrictions).message) return;
    if (inline) trigger.current?.focus({ preventScroll: true });
    setPresentation(null);
    props.onChange(mode);
  }

  return (
    <div
      ref={root}
      className="relative inline-flex shrink-0 align-middle"
      onBlur={(event) => {
        if (inline && !event.currentTarget.contains(event.relatedTarget)) setPresentation(null);
      }}
    >
      <button
        ref={trigger}
        type="button"
        aria-label={t("Permissions")}
        aria-description={`${t(current.label)}. ${t(message ?? current.description)}`}
        title={message ? t(message) : undefined}
        aria-expanded={presentation !== null}
        aria-controls={presentation ? id : undefined}
        tabIndex={inline ? -1 : undefined}
        className={cn("composer-access-trigger no-drag", inline && "pointer-events-none opacity-0")}
        onClick={() => {
          if (!presentation) props.restrictions?.onOpen?.();
          setFocusedMode(null);
          setHoveredMode(null);
          setPresentation(
            presentation
              ? null
              : fitsRail(root.current, labelMeasure.current, railWidth)
                ? "inline"
                : "menu",
          );
        }}
      >
        <span className="composer-access-trigger-icon">
          <CurrentIcon aria-hidden="true" className="size-4" />
        </span>
        <span className="composer-runtime-label composer-access-label hidden sm:inline">
          {t(current.label)}
        </span>
      </button>
      <span
        ref={labelMeasure}
        className="composer-access-label composer-access-label-measure"
        aria-hidden="true"
      >
        {options.map((mode) => (
          <span key={mode}>{t(runtimeModeConfig[mode].label)}</span>
        ))}
      </span>
      {inline && (
        <div
          ref={rail}
          id={id}
          role="toolbar"
          aria-label={t("Permissions")}
          className="composer-access-rail"
          data-animate={animate || undefined}
          style={
            {
              "--composer-access-open-width": `${railWidth}px`,
              "--composer-access-selected-offset": `${options.indexOf(currentMode) * OPTION_WIDTH}px`,
            } as CSSProperties
          }
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              trigger.current?.focus({ preventScroll: true });
              setPresentation(null);
              return;
            }
            if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
            event.preventDefault();
            setHoveredMode(null);
            const index = focusMode ? modes.indexOf(focusMode) : 0;
            const rtl = getComputedStyle(event.currentTarget).direction === "rtl";
            const step = (event.key === "ArrowRight") !== rtl ? 1 : -1;
            const next =
              event.key === "Home"
                ? modes[0]
                : event.key === "End"
                  ? modes.at(-1)
                  : modes[(index + step + modes.length) % modes.length];
            if (next) setFocusedMode(next);
          }}
        >
          <div className="composer-access-options">
            <div className="composer-access-track">
              {options.map((mode) => {
                const config = runtimeModeConfig[mode];
                const Icon = config.icon;
                return (
                  <button
                    key={mode}
                    type="button"
                    className="composer-access-choice"
                    aria-label={t(config.label)}
                    aria-description={t(config.description)}
                    aria-pressed={mode === currentMode}
                    disabled={!modes.includes(mode)}
                    tabIndex={focusMode === mode ? 0 : -1}
                    onPointerEnter={() => setHoveredMode(mode)}
                    onPointerLeave={() => setHoveredMode(null)}
                    onClick={() => chooseMode(mode)}
                  >
                    <Icon aria-hidden="true" className="size-4" />
                  </button>
                );
              })}
            </div>
          </div>
          <span className="composer-access-label composer-access-preview" aria-hidden="true">
            {t(runtimeModeConfig[previewMode].label)}
          </span>
        </div>
      )}
      <Popover
        open={presentation !== null && !inline}
        onOpenChange={(open, details) => {
          if (
            !open &&
            details.event.target instanceof Node &&
            trigger.current?.contains(details.event.target)
          )
            return;
          if (!open) setPresentation(null);
        }}
      >
        <PopoverPopup
          id={inline ? undefined : id}
          anchor={trigger}
          finalFocus={trigger}
          align="start"
          side="top"
          sideOffset={8}
          className="mode-access-popup"
          viewportClassName="!p-0"
        >
          <div role="radiogroup" aria-label={t("Permissions")} className="cm-list">
            <div role="presentation" className="cm-heading">
              {t("Access")}
            </div>
            {options.map((mode) => {
              const config = runtimeModeConfig[mode];
              const Icon = config.icon;
              const reason = permissionPresentation(mode, props.restrictions).message;
              const selected = mode === effective;
              const unavailable = !modes.includes(mode) || !!reason;
              return (
                <button
                  key={mode}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  aria-disabled={unavailable ? true : undefined}
                  className="cm-item no-drag aria-disabled:cursor-default aria-disabled:text-muted-foreground"
                  onClick={() => chooseMode(mode)}
                >
                  <Icon aria-hidden="true" className="cm-item-icon size-4" />
                  <span className="cm-item-text">
                    <span className="cm-item-name">{t(config.label)}</span>
                    <span className="cm-item-support">
                      {missingSandbox && unavailable
                        ? t("Choose a mode this account permits.")
                        : t(reason ?? config.description)}
                    </span>
                  </span>
                  {reason ? (
                    <LockKeyholeIcon aria-hidden="true" className="cm-item-icon size-3.5" />
                  ) : selected ? (
                    <CheckIcon aria-hidden="true" className="cm-item-check" />
                  ) : null}
                </button>
              );
            })}
          </div>
        </PopoverPopup>
      </Popover>
    </div>
  );
}

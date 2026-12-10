import type { ManagedPolicySummary } from "@tabs/contracts";
import { LockIcon } from "lucide-react";
import { ManagedPolicyNotice } from "./ManagedPolicyNotice";
import { type ReactNode, useEffect, useId, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { cn } from "../../lib/utils";
import { useTheme } from "../../hooks/useTheme";
import { getActiveFontCombo, getFontComboPageHeading } from "../../lib/themes";
import { useSettingsLabsStore } from "../../stores/settingsLabsStore";
import { interfaceStudyAccent } from "../../lib/interfaceStudy";
import { useT } from "../../i18n/I18nProvider";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

export function SettingsHeaderPortal({ children }: { children: ReactNode }) {
  const [target, setTarget] = useState<Element | null>(null);
  useEffect(() => {
    setTarget(document.getElementById("settings-header-actions"));
  }, []);
  if (!target) return null;
  return createPortal(children, target);
}

/** The heading (and optional description / action) that sits above a settings box. */
export function SettingsSubheading({
  title,
  description,
  headerAction,
  tourSetupStep,
  className,
}: {
  className?: string;
  title: string;
  description?: ReactNode;
  headerAction?: ReactNode;
  tourSetupStep?: string | undefined;
}) {
  const { fontPreferences } = useTheme();
  const activeFontCombo = useMemo(() => getActiveFontCombo(fontPreferences), [fontPreferences]);

  return (
    <div
      className={cn(
        "flex min-w-0 flex-wrap items-start justify-between gap-x-4 gap-y-2",
        className,
      )}
    >
      <div className="min-w-0 wrap-anywhere">
        {activeFontCombo.isNeutral && activeFontCombo.id !== "custom" ? (
          <h3
            data-tour-setup-step={tourSetupStep}
            className="text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground"
          >
            {title}
          </h3>
        ) : (
          <h2
            data-tour-setup-step={tourSetupStep}
            className={cn(
              "text-[18px] leading-relaxed text-foreground/80",
              activeFontCombo.serifClass,
            )}
            style={{
              fontFamily: "var(--font-section, var(--font-display))",
              fontWeight: "var(--font-section-weight)" as React.CSSProperties["fontWeight"],
              fontStyle: "var(--font-section-style)" as React.CSSProperties["fontStyle"],
              textTransform:
                "var(--font-section-transform)" as React.CSSProperties["textTransform"],
              letterSpacing: "var(--font-section-tracking)",
            }}
          >
            {title}
          </h2>
        )}
        {description ? (
          <div
            className="mt-1 text-xs text-muted-foreground/80 leading-normal font-normal"
            style={{
              fontFamily: "var(--font-supporting, var(--font-sans))",
              fontWeight: "var(--font-supporting-weight, 400)" as React.CSSProperties["fontWeight"],
            }}
          >
            {description}
          </div>
        ) : null}
      </div>
      {headerAction ? <div className="min-w-0 max-w-full wrap-anywhere">{headerAction}</div> : null}
    </div>
  );
}

export function SettingsSection({
  title,
  description,
  headerAction,
  className,
  contentClassName,
  children,
  searchId,
}: {
  title: string;
  description?: ReactNode;
  headerAction?: ReactNode;
  className?: string;
  contentClassName?: string;
  children: ReactNode;
  searchId?: string;
}) {
  const { fontPreferences } = useTheme();
  const activeFontCombo = useMemo(() => getActiveFontCombo(fontPreferences), [fontPreferences]);

  return (
    <section
      data-slot="settings-section"
      data-setting-id={searchId}
      tabIndex={searchId ? -1 : undefined}
      aria-label={searchId ? title : undefined}
      style={interfaceStudyAccent(title)}
      className={cn(
        "space-y-3",
        activeFontCombo.isNeutral && activeFontCombo.id !== "custom" ? "pt-2" : "pt-0 -mt-2",
        className,
      )}
    >
      <SettingsSubheading title={title} description={description} headerAction={headerAction} />
      <div
        data-slot="settings-section-panel"
        className={cn(
          "relative overflow-hidden rounded-surface border bg-card not-dark:bg-clip-padding text-card-foreground shadow-xs/5 before:pointer-events-none before:absolute before:inset-0 before:rounded-[calc(var(--radius-surface)-1px)] before:shadow-[0_1px_--theme(--color-black/4%)] dark:before:shadow-[0_-1px_--theme(--color-white/6%)]",
          contentClassName,
        )}
      >
        {children}
      </div>
    </section>
  );
}

export function SettingsRow({
  title,
  description,
  status,
  managedPolicy,
  resetAction,
  titleAccessory,
  control,
  children,
  searchId,
}: {
  title: string;
  description: string;
  status?: ReactNode;
  managedPolicy?: ManagedPolicySummary | undefined;
  resetAction?: ReactNode;
  /** A small live preview that sits on the title line, after the reset button. */
  titleAccessory?: ReactNode;
  control?: ReactNode;
  /** Content rendered full-width beneath the row (lists, editors, forms), inside the same row. */
  children?: ReactNode;
  searchId?: string;
}) {
  const titleId = useId();
  const policyId = useId();
  return (
    <div
      className="@container/settings-row border-t border-border px-4 py-4 first:border-t-0 sm:px-5"
      data-slot="settings-row"
      data-setting-id={searchId}
      tabIndex={searchId ? -1 : undefined}
      role={managedPolicy || searchId ? "group" : undefined}
      aria-labelledby={managedPolicy || searchId ? titleId : undefined}
      aria-describedby={managedPolicy ? policyId : undefined}
    >
      <div className="flex flex-col gap-3 @min-[30rem]/settings-row:flex-row @min-[30rem]/settings-row:flex-wrap @min-[30rem]/settings-row:items-center @min-[30rem]/settings-row:justify-between">
        <div className="min-w-0 flex-1 space-y-1 wrap-anywhere @min-[30rem]/settings-row:basis-48">
          <div className="flex min-h-5 flex-wrap items-center gap-1.5">
            <h3
              id={managedPolicy || searchId ? titleId : undefined}
              className="flex min-w-0 items-center gap-2 text-[14.5px] font-medium tracking-[0.035em] text-foreground"
              style={{
                fontFamily: "var(--font-row, var(--font-sans))",
                fontWeight: "var(--font-row-weight, 500)" as React.CSSProperties["fontWeight"],
                letterSpacing: "var(--font-row-tracking, 0.035em)",
              }}
            >
              {title}
              {managedPolicy ? (
                <LockIcon
                  aria-hidden="true"
                  data-slot="managed-policy-lock"
                  className="size-3 shrink-0 text-muted-foreground/70"
                />
              ) : null}
            </h3>
            <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center">
              {managedPolicy ? null : resetAction}
            </span>
            {titleAccessory ? (
              <span className="ml-1 inline-flex items-center">{titleAccessory}</span>
            ) : null}
          </div>
          {description ? (
            <p
              className="text-xs text-muted-foreground/80 leading-relaxed font-normal"
              style={{
                fontFamily: "var(--font-supporting, var(--font-sans))",
                fontWeight:
                  "var(--font-supporting-weight, 400)" as React.CSSProperties["fontWeight"],
              }}
            >
              {description}
            </p>
          ) : null}
          {managedPolicy ? <ManagedPolicyNotice id={policyId} policy={managedPolicy} /> : null}
          {status ? (
            <div
              className="pt-1 text-[11px] text-muted-foreground/80 font-normal"
              style={{
                fontFamily: "var(--font-supporting, var(--font-sans))",
                fontWeight:
                  "var(--font-supporting-weight, 400)" as React.CSSProperties["fontWeight"],
              }}
            >
              {status}
            </div>
          ) : null}
        </div>
        {control ? (
          <div className="flex w-full min-w-0 max-w-full flex-wrap items-center gap-2 @min-[30rem]/settings-row:w-auto @min-[30rem]/settings-row:justify-end">
            {control}
          </div>
        ) : null}
      </div>
      {children}
    </div>
  );
}

export function SettingResetButton({ label, onClick }: { label: string; onClick: () => void }) {
  const t = useT();
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={t("Reset {label} to default", { label })}
            className="size-5 rounded-full p-0 text-muted-foreground hover:text-foreground cursor-pointer"
            onClick={(event) => {
              event.stopPropagation();
              onClick();
            }}
          >
            <span className="sr-only">{t("Reset {label}", { label })}</span>
            <svg
              className="size-3"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
              <path d="M3 3v5h5" />
            </svg>
          </Button>
        }
      />
      <TooltipPopup side="top">{t("Reset to default")}</TooltipPopup>
    </Tooltip>
  );
}

/** Shared page title so standalone settings pages use the same typography as section headers. */
export function SettingsPageTitle({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  const { fontPreferences } = useTheme();
  const pageHeading = getFontComboPageHeading(getActiveFontCombo(fontPreferences), fontPreferences);
  return (
    <h2
      data-slot="settings-page-title"
      className={cn(
        "min-w-0 wrap-anywhere text-[28px] leading-relaxed pb-1 text-foreground font-bold",
        pageHeading.className,
        className,
      )}
      style={{
        fontFamily: pageHeading.fontFamily,
        fontSize: pageHeading.fontSize,
        fontWeight: pageHeading.fontWeight,
        letterSpacing: pageHeading.letterSpacing,
        textTransform: pageHeading.textTransform,
      }}
    >
      {children}
    </h2>
  );
}

export function SettingsDivider() {
  return (
    <div
      aria-hidden="true"
      data-slot="settings-divider"
      className="my-5 h-[5px] w-full rounded-full bg-[linear-gradient(to_right,rgba(0,0,0,0.12),transparent)] dark:bg-[linear-gradient(to_right,rgba(255,255,255,0.25),transparent)]"
    />
  );
}

export function SettingsSectionHeader({
  title,
  description,
  actions,
  preTitle,
}: {
  title: string;
  description: ReactNode;
  actions?: ReactNode;
  preTitle?: ReactNode;
}) {
  const editorial = useSettingsLabsStore((state) => state.editorialSettings);
  const t = useT();
  const editorialSummary = Object.entries(SETTINGS_PAGE_SUMMARIES).find(
    ([key]) => key === title || t(key) === title,
  )?.[1];

  return (
    <div data-slot="settings-page-header">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="flex items-center gap-3 flex-wrap">
            {preTitle}
            <SettingsPageTitle>{title}</SettingsPageTitle>
          </div>
        </div>
        {actions ? (
          <div className="flex max-w-full flex-wrap items-center gap-2">{actions}</div>
        ) : null}
      </div>
      <p
        className="mt-1.5 w-full wrap-anywhere text-sm leading-relaxed text-muted-foreground"
        style={{
          fontFamily: "var(--font-supporting, var(--font-sans))",
          fontStyle: "var(--font-supporting-style)" as React.CSSProperties["fontStyle"],
        }}
      >
        {editorial && editorialSummary ? t(editorialSummary) : description}
      </p>
      <SettingsDivider />
    </div>
  );
}

const SETTINGS_PAGE_SUMMARIES: Record<string, string> = {
  General: "Make Tabs work your way.",
  Notifications: "Choose what reaches you.",
  Themes: "Your colors, type, and finishing touches.",
  Animations: "Set the pace of your workspace.",
  Providers: "Connect your agents and models.",
  "Usage & Limits": "Track usage and provider availability.",
  Diagnostics: "Inspect performance and troubleshoot.",
  Documentation: "Find guides and references.",
  "Source Control": "Configure your Git workflow.",
  Connections: "Manage connected services.",
  Workspace: "Tune your projects and workspace.",
  "Browser Profiles": "Keep browsing contexts separate.",
  Keybindings: "Make shortcuts your own.",
  About: "Build details and updates.",
  Devices: "Simulators and emulators beside your threads.",
  Labs: "Try what comes next.",
};

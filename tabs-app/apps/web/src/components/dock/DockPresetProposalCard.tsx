import { ThreadId, type ProjectId } from "@tabs/contracts";
import { ListPlusIcon } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { Textarea } from "~/components/ui/textarea";
import { useT } from "~/i18n/I18nProvider";
import { getThreadTerminalState } from "~/state/terminal";
import { workspaceShellActions } from "~/state/workspaceShell";
import { useWorkspaceShellStore } from "~/workspaceShellStore";
import {
  applyDockPresetReview,
  createDockPresetReview,
  DOCK_PRESET_COMMAND_MAX,
  DOCK_PRESET_CWD_MAX,
  DOCK_PRESET_LABEL_MAX,
  normalizeDockPresetReviewRow,
  type DockPresetReviewResult,
  type DockPresetReviewRow,
  type DockProposedPreset,
} from "./dockPresetProposal";

export interface DockPresetProjectScope {
  readonly id: ProjectId;
  readonly cwd: string;
  readonly name: string;
}

type ReviewError = Exclude<DockPresetReviewResult, { readonly ok: true }>;
type ReviewStep = DockPresetReviewRow & { readonly reviewed: boolean };

export function DockPresetProposalCard({
  project,
  presets,
}: {
  readonly project: DockPresetProjectScope;
  readonly presets: readonly DockProposedPreset[];
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<readonly ReviewStep[]>([]);
  const [step, setStep] = useState(0);
  const [error, setError] = useState<ReviewError | "save-failed" | null>(null);
  const [saved, setSaved] = useState<number | null>(null);
  const decisionId = useId();
  const stepHeading = useRef<HTMLHeadingElement>(null);
  const row = rows[step];
  const kept = rows.filter((entry) => entry.selected);
  const invalidTarget = Boolean(row?.updateLabel && !row.target);

  useLayoutEffect(() => {
    if (open) stepHeading.current?.focus();
  }, [open, step]);

  const changeOpen = (next: boolean) => {
    if (next) {
      const projectSettings =
        useWorkspaceShellStore.getState().projectSettingsByProjectId[project.id];
      setRows(
        createDockPresetReview(presets, projectSettings?.serverPresets ?? []).map((entry) => ({
          ...entry,
          selected: false,
          reviewed: false,
        })),
      );
      setStep(0);
      setError(null);
    }
    setOpen(next);
  };
  const goTo = (index: number) => {
    setStep(index);
    setError(null);
  };
  const updateRow = (patch: Partial<DockPresetReviewRow>) => {
    setRows((value) =>
      value.map((entry, index) => (index === step ? { ...entry, ...patch } : entry)),
    );
    setError(null);
  };
  const decide = (selected: boolean) => {
    if (!row || (selected && invalidTarget)) return;
    if (selected && !normalizeDockPresetReviewRow(row)) {
      setError({ ok: false, reason: "invalid-preset", label: row.label });
      return;
    }
    const nextRows = rows.map((entry, index) =>
      index === step ? { ...entry, selected, reviewed: true } : entry,
    );
    setRows(nextRows);
    const remaining = nextRows.findIndex((entry) => !entry.reviewed);
    goTo(remaining === -1 ? rows.length : remaining);
  };

  const save = () => {
    const terminalState = getThreadTerminalState(ThreadId.makeUnsafe(`server:${project.id}`));
    const attempt: { result?: DockPresetReviewResult } = {};
    try {
      workspaceShellActions.upsertProjectSettings(project.id, (current) => {
        const result = applyDockPresetReview({
          current: current.serverPresets,
          rows,
          projectCwd: project.cwd,
          runningIds: terminalState.runningTerminalIds,
          createId: () => `preset-${crypto.randomUUID()}`,
        });
        attempt.result = result;
        return result.ok ? { ...current, serverPresets: result.presets } : current;
      });
    } catch {
      setError("save-failed");
      return;
    }
    const outcome = attempt.result;
    if (outcome?.ok) {
      setSaved(outcome.count);
      setOpen(false);
    } else {
      setError(outcome ?? "save-failed");
    }
  };
  const errorText = (() => {
    if (error === null) return null;
    if (error === "save-failed") return t("Could not save the Dock presets. Try again.");
    const label = error.label || t("Untitled preset");
    switch (error.reason) {
      case "empty":
        return t("Keep at least one preset to save.");
      case "invalid-preset":
        return t("Check the name, command, and project-relative folder for {label}.", { label });
      case "duplicate-label":
        return t("Dock already has a preset named {label}. Choose another name.", { label });
      case "changed-preset":
        return t(
          "{label} changed during review. Skip it or reopen the review to see the latest preset.",
          {
            label,
          },
        );
      case "running-preset":
        return t("Stop {label} in Dock before updating it.", { label });
    }
  })();

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <section
        aria-label={t("Dock preset proposal")}
        className="my-2 flex min-w-0 flex-wrap items-center justify-between gap-2.5 rounded-surface border border-border/70 bg-background/75 px-3.5 py-3"
      >
        <div className="flex min-w-0 flex-1 items-start gap-2.5">
          <ListPlusIcon
            aria-hidden="true"
            className="mt-0.5 size-4 shrink-0 text-muted-foreground"
          />
          <div className="min-w-0">
            <p className="text-sm font-medium text-foreground">{t("Dock preset proposal")}</p>
            <p className="wrap-anywhere text-xs text-muted-foreground">
              {t("{count} for {project}", { count: presets.length, project: project.name })}
            </p>
            {saved !== null && (
              <p role="status" className="text-xs text-muted-foreground">
                {t("Saved to Dock ({count})", { count: saved })}
              </p>
            )}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <DialogTrigger render={<Button type="button" size="sm" variant="outline" />}>
            {t("Review presets")}
          </DialogTrigger>
          {saved !== null && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => workspaceShellActions.setActiveTool(project.id, "server")}
            >
              {t("Open Dock")}
            </Button>
          )}
        </div>
      </section>
      <DialogPopup
        className="max-w-xl"
        closeLabel={t("Close preset review")}
        initialFocus={stepHeading}
      >
        <DialogHeader className="shrink-0">
          <DialogTitle>{t("Review Dock presets")}</DialogTitle>
          <DialogDescription className="wrap-anywhere">{project.name}</DialogDescription>
        </DialogHeader>
        <DialogPanel className="min-w-0 space-y-4 pt-2" scrollFade={false}>
          {row ? (
            <>
              <div className="space-y-1">
                <p className="text-xs text-muted-foreground">
                  {t("Preset {step} of {total}", { step: step + 1, total: rows.length })}
                </p>
                <h3
                  ref={stepHeading}
                  tabIndex={-1}
                  className="wrap-anywhere text-base font-semibold"
                >
                  {row.updateLabel
                    ? t("Update {label}", { label: row.updateLabel })
                    : t("Add {label}", { label: presets[step]?.label ?? row.label })}
                </h3>
              </div>
              {invalidTarget ? (
                <p className="text-sm text-muted-foreground">
                  {t("There is no unique Dock preset with that name.")}
                </p>
              ) : (
                <div className="grid min-w-0 gap-3 sm:grid-cols-2">
                  <label className="grid min-w-0 gap-1.5 text-xs text-muted-foreground">
                    <span>{t("Name")}</span>
                    <Input
                      size="sm"
                      value={row.label}
                      maxLength={DOCK_PRESET_LABEL_MAX}
                      onChange={(event) => updateRow({ label: event.target.value })}
                    />
                  </label>
                  <label className="grid min-w-0 gap-1.5 text-xs text-muted-foreground">
                    <span>{t("Working folder")}</span>
                    <Input
                      size="sm"
                      value={row.cwd ?? ""}
                      maxLength={DOCK_PRESET_CWD_MAX}
                      placeholder={
                        row.target && row.cwd === undefined
                          ? t("Keep current folder")
                          : t("Project root")
                      }
                      onChange={(event) => updateRow({ cwd: event.target.value })}
                    />
                  </label>
                  <label className="grid min-w-0 gap-1.5 text-xs text-muted-foreground sm:col-span-2">
                    <span>{row.target ? t("Proposed command") : t("Command")}</span>
                    <Textarea
                      className="max-h-48 rounded-[var(--radius-joined)] before:rounded-[calc(var(--radius-joined)-1px)] [&_textarea]:wrap-anywhere [&_textarea]:font-mono [&_textarea]:leading-relaxed"
                      value={row.command}
                      maxLength={DOCK_PRESET_COMMAND_MAX}
                      onChange={(event) => updateRow({ command: event.target.value })}
                    />
                  </label>
                  {row.target && (
                    <div className="min-w-0 space-y-1.5 rounded-[var(--radius-joined)] border border-border/70 px-3 py-2.5 text-xs text-muted-foreground sm:col-span-2">
                      <p>{t("Current command")}</p>
                      <code className="block wrap-anywhere whitespace-pre-wrap text-foreground">
                        {(row.target.commands.length > 0
                          ? row.target.commands
                          : [row.target.command ?? ""]
                        ).join("\n")}
                      </code>
                      <p className="wrap-anywhere">
                        {t("Current folder {folder}", {
                          folder: row.target.cwd || t("Project root"),
                        })}
                      </p>
                      {row.target.autoStart && (
                        <p>{t("Saving this change turns off auto-start for this preset.")}</p>
                      )}
                    </div>
                  )}
                </div>
              )}
            </>
          ) : (
            <>
              <h3 ref={stepHeading} tabIndex={-1} className="text-base font-semibold">
                {kept.length ? t("Ready to save") : t("No presets kept")}
              </h3>
              <ul className="divide-y divide-border/70 rounded-[var(--radius-joined)] border border-border/70">
                {rows.map((entry, index) => (
                  <li key={index} className="min-w-0">
                    <Button
                      type="button"
                      variant="ghost"
                      className="h-auto min-h-9 w-full justify-between gap-3 whitespace-normal px-3 py-2 text-start sm:h-auto"
                      aria-label={t("Review {label}", {
                        label: entry.label || t("Untitled preset"),
                      })}
                      aria-describedby={`${decisionId}-${index}`}
                      onClick={() => goTo(index)}
                    >
                      <span className="min-w-0 wrap-anywhere">
                        {entry.label || t("Untitled preset")}
                      </span>
                      <span
                        id={`${decisionId}-${index}`}
                        className="shrink-0 text-xs text-muted-foreground"
                      >
                        {entry.selected ? t("Kept") : t("Skipped")}
                      </span>
                    </Button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </DialogPanel>
        <DialogFooter className="shrink-0 flex-row flex-wrap items-center justify-end gap-2">
          {errorText && (
            <p role="alert" className="w-full wrap-anywhere text-sm text-destructive">
              {errorText}
            </p>
          )}
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="me-auto"
            disabled={step === 0}
            onClick={() => goTo(step - 1)}
          >
            {t("Back")}
          </Button>
          {row ? (
            <>
              <Button type="button" size="sm" variant="outline" onClick={() => decide(false)}>
                {t("Skip preset")}
              </Button>
              <Button type="button" size="sm" disabled={invalidTarget} onClick={() => decide(true)}>
                {t("Keep preset")}
              </Button>
            </>
          ) : kept.length ? (
            <Button type="button" size="sm" onClick={save}>
              {t("Save to Dock ({count})", { count: kept.length })}
            </Button>
          ) : (
            <DialogClose render={<Button type="button" size="sm" />}>{t("Done")}</DialogClose>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

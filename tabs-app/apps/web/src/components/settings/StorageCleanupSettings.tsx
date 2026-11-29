import { useEffect, useRef, useState } from "react";
import type { StorageCleanupReport } from "@tabs/contracts";
import { resolveWorktreeCleanup } from "@tabs/shared/projectSettings";
import { useConfirm } from "~/hooks/useConfirm";
import { ensureNativeApi } from "~/nativeApi";
import { useServerConfig, useServerSettings } from "~/state/settings";
import { Button } from "../ui/button";
import { Details, Summary } from "../ui/disclosure";
import { SettingsRow, SettingsSection } from "./SettingsLayout";
import { maintenanceBytes } from "./WorkspaceMaintenanceView";

const categoryNames = {
  worktree: "Worktrees",
  logs: "Rotated logs",
  "browser-artifacts": "Browser artifacts",
} satisfies Record<StorageCleanupReport["entries"][number]["kind"], string>;

export function StorageCleanupSettings({ onComplete }: { onComplete: () => void }) {
  const environment = useServerConfig()?.environment;
  const settings = useServerSettings();
  const maintenance = ensureNativeApi().maintenance;
  const { confirm, confirmDialog } = useConfirm();
  const [report, setReport] = useState<StorageCleanupReport | null>();
  const [reportUnavailable, setReportUnavailable] = useState(false);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestPending = useRef(false);
  const supported = environment?.capabilities.storageCleanupRun === true;
  const environmentId = environment?.environmentId;

  useEffect(() => {
    if (!supported) return;
    setReport(undefined);
    setReportUnavailable(false);
    return maintenance?.subscribeStorageCleanupReport?.(
      (next) => {
        setReport(next);
        setReportUnavailable(false);
      },
      () => setReportUnavailable(true),
    );
  }, [environmentId, maintenance, supported]);

  const runStorageCleanup = maintenance?.runStorageCleanup;
  if (!supported || !maintenance?.subscribeStorageCleanupReport || !runStorageCleanup) return null;

  const worktreeEligible = [null, ...Object.keys(settings.projectSettingsOverrides)].some((id) => {
    const rules = resolveWorktreeCleanup(
      settings,
      id as Parameters<typeof resolveWorktreeCleanup>[1],
    );
    return (
      rules.worktreeAfterDays !== null ||
      rules.worktreeOnMerge ||
      rules.worktreeOnDelete ||
      rules.worktreeUnchanged
    );
  });
  const hasRules =
    worktreeEligible ||
    settings.storageCleanup.logsAfterDays !== null ||
    settings.storageCleanup.browserArtifactsAfterDays !== null;

  const run = async () => {
    if (!hasRules || requestPending.current) return;
    requestPending.current = true;
    setError(null);
    try {
      if (
        !(await confirm(
          "Apply the configured retention rules on this server now? Eligible worktrees, rotated logs, and browser artifacts may be permanently deleted. Git branches are kept.",
        ))
      )
        return;
      setRunning(true);
      const completed = await runStorageCleanup();
      setReport((latest) =>
        latest && latest.finishedAt > completed.finishedAt ? latest : completed,
      );
      setReportUnavailable(false);
      onComplete();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not run storage cleanup.");
    } finally {
      requestPending.current = false;
      setRunning(false);
    }
  };

  return (
    <SettingsSection title="Storage cleanup">
      <SettingsRow
        title="Run retention cleanup"
        description={
          hasRules
            ? "Apply the retention rules configured for this server."
            : "Enable a retention rule to run cleanup."
        }
        control={
          <Button
            size="sm"
            variant="outline"
            disabled={!hasRules || running}
            onClick={() => void run()}
          >
            {running ? "Cleaning up…" : "Run cleanup…"}
          </Button>
        }
      />
      <div className="space-y-2 border-t border-border px-4 py-4 text-sm sm:px-5">
        <p role="status" className="text-muted-foreground">
          {running
            ? "Storage cleanup is running."
            : reportUnavailable
              ? "The latest cleanup report is unavailable."
              : report === undefined
                ? "Loading the latest cleanup report…"
                : report === null
                  ? "Cleanup has not run yet."
                  : `${report.trigger === "manual" ? "Manual" : "Scheduled"} cleanup on ${new Date(
                      report.finishedAt,
                    ).toLocaleString()}. ${report.counts.removed} removed, ${report.counts.kept} kept, ${report.counts.failed} failed. ${maintenanceBytes(report.bytesFreed)} reclaimed from files.`}
        </p>
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
        {report?.limitReached && (
          <p className="text-muted-foreground">
            Cleanup reached its batch limit. More items may be eligible.
          </p>
        )}
        {report && report.entries.length > 0 && (
          <Details className="wm-log-details">
            <Summary>View cleanup details</Summary>
            <ul className="space-y-2">
              {report.entries.map((entry, index) => (
                <li key={`${entry.kind}:${entry.path ?? ""}:${index}`} className="break-all">
                  <strong>{categoryNames[entry.kind]}</strong>{" "}
                  <span>
                    {entry.outcome}. {entry.reason}
                    {entry.files
                      ? ` ${entry.files} files, ${maintenanceBytes(entry.bytes ?? 0)}.`
                      : ""}
                  </span>
                  {entry.path && <p className="text-muted-foreground">{entry.path}</p>}
                </li>
              ))}
            </ul>
            {report.omittedCount > 0 && (
              <p className="text-muted-foreground">
                {report.omittedCount} additional entries are included in the totals.
              </p>
            )}
          </Details>
        )}
      </div>
      {confirmDialog}
    </SettingsSection>
  );
}

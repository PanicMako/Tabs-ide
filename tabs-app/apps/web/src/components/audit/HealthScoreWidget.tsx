import React from "react";
import type { AuditScanSummary } from "@tabs/contracts";
import { Badge } from "../ui/badge";

export function HealthScoreWidget({ summary }: { summary: AuditScanSummary }) {
  const rawScore = summary?.healthScore;
  const score = typeof rawScore === "number" && !isNaN(rawScore) ? Math.round(rawScore) : 100;

  const filesCount = summary?.filesInspected ?? 0;
  const rawDuration = summary?.durationMs;
  const durationSec =
    typeof rawDuration === "number" && !isNaN(rawDuration) && rawDuration > 0
      ? (rawDuration / 1000).toFixed(1)
      : "0.0";

  const totalFindings = summary?.totalFindings ?? 0;
  const criticalCount = summary?.criticalCount ?? 0;
  const errorCount = summary?.errorCount ?? 0;
  const warningCount = summary?.warningCount ?? 0;
  const infoCount = summary?.infoCount ?? 0;

  let scoreColor = "text-success bg-success/10 border-success/30";
  let statusText = "No High-Severity Findings";

  if (score < 60) {
    scoreColor = "text-destructive bg-destructive/10 border-destructive/30";
    statusText = "Critical Issues Detected";
  } else if (score < 85) {
    scoreColor = "text-warning bg-warning/10 border-warning/30";
    statusText = "Attention Recommended";
  }

  return (
    <div
      className="flex flex-wrap items-center justify-between gap-4 p-5 border border-border rounded-surface text-foreground font-sans shadow-sm"
      style={{ backgroundColor: "var(--bg-surface)" }}
    >
      <div className="flex items-center gap-4">
        <div
          className={`flex h-16 w-16 shrink-0 items-center justify-center rounded-surface border-2 font-sans tabular-nums text-2xl font-bold ${scoreColor}`}
        >
          {score}
        </div>
        <div>
          <div className="flex items-center gap-2">
            <h3 className="text-base font-semibold text-foreground">Review Finding Score</h3>
            <Badge variant="outline" className="text-xs border-border">
              {statusText}
            </Badge>
          </div>
          <p className="text-xs text-muted-foreground mt-1 font-sans">
            Inspected {filesCount} file{filesCount === 1 ? "" : "s"} in {durationSec}s • Total
            findings: {totalFindings}
          </p>
        </div>
      </div>

      <div className="flex items-center gap-2.5">
        <div className="flex flex-col items-center px-3 py-1.5 bg-destructive/10 border border-destructive/30 rounded-control">
          <span className="text-xs font-medium text-destructive">Critical</span>
          <span className="text-sm font-bold text-foreground">{criticalCount}</span>
        </div>
        <div className="flex flex-col items-center px-3 py-1.5 bg-warning/10 border border-warning/30 rounded-control">
          <span className="text-xs font-medium text-warning">Errors</span>
          <span className="text-sm font-bold text-foreground">{errorCount}</span>
        </div>
        <div className="flex flex-col items-center px-3 py-1.5 bg-warning/10 border border-warning/30 rounded-control">
          <span className="text-xs font-medium text-warning">Warnings</span>
          <span className="text-sm font-bold text-foreground">{warningCount}</span>
        </div>
        <div className="flex flex-col items-center px-3 py-1.5 bg-info/10 border border-info/30 rounded-control">
          <span className="text-xs font-medium text-info">Info</span>
          <span className="text-sm font-bold text-foreground">{infoCount}</span>
        </div>
      </div>
    </div>
  );
}

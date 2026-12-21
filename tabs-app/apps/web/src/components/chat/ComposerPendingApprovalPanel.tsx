import { memo } from "react";
import { ShieldQuestionIcon } from "lucide-react";
import { useT } from "~/i18n/I18nProvider";
import { type PendingApproval } from "../../session-logic";

interface ComposerPendingApprovalPanelProps {
  approval: PendingApproval;
  pendingCount: number;
}

export const ComposerPendingApprovalPanel = memo(function ComposerPendingApprovalPanel({
  approval,
  pendingCount,
}: ComposerPendingApprovalPanelProps) {
  const t = useT();
  const summary = {
    command: t("Run this command?"),
    "file-read": t("Allow reading this file?"),
    "file-change": t("Allow these file changes?"),
    "mcp-elicitation": t("Allow this app request?"),
    permission: t("Grant this permission?"),
  }[approval.requestKind];

  return (
    <div className="min-w-0 px-4 py-3" role="status">
      <div className="flex min-w-0 items-center gap-2 text-sm font-medium">
        <ShieldQuestionIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        <span>{summary}</span>
        {approval.appName ? (
          <span className="truncate text-xs text-muted-foreground">{approval.appName}</span>
        ) : null}
        {pendingCount > 1 ? (
          <span className="ml-auto text-xs tabular-nums text-muted-foreground">
            1/{pendingCount}
          </span>
        ) : null}
      </div>
      {approval.detail && approval.detail !== approval.command ? (
        <div
          dir="auto"
          className="mt-1.5 max-h-32 overflow-y-auto whitespace-pre-wrap break-words text-xs leading-relaxed text-muted-foreground [overflow-wrap:anywhere]"
        >
          {approval.detail}
        </div>
      ) : null}
      {approval.command ? (
        <pre
          dir="ltr"
          className="mt-2 max-h-32 select-text overflow-auto rounded-md bg-muted px-2.5 py-2 font-mono text-xs whitespace-pre-wrap [overflow-wrap:anywhere]"
        >
          {approval.command}
        </pre>
      ) : null}
    </div>
  );
});

import type { EnvironmentId, UsageLimitsReport } from "@tabs/contracts";
import { limitsNotice } from "@tabs/shared/usageLimits";
import { Dialog, DialogDescription, DialogPopup, DialogTitle } from "../ui/dialog";
import { LimitWindows, ResetCredits } from "../usage/UsageLimits";

export function ComposerUsageReport({
  report,
  environmentId,
  onClose,
}: {
  report: UsageLimitsReport;
  environmentId: EnvironmentId;
  onClose: () => void;
}) {
  const now = Date.parse(report.createdAt);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="max-h-[75vh] overflow-y-auto">
        <DialogTitle>Usage limits</DialogTitle>
        <DialogDescription>
          Reported limits for accounts on the selected provider.
        </DialogDescription>
        {report.accounts.map((account, index) => {
          const notice = limitsNotice(account.limits);
          const credit =
            account.resetCreditInput ??
            (account.instanceId ? { instanceId: account.instanceId } : null);
          return (
            <section key={account.id} className="mt-3 space-y-2 border-t border-border pt-3">
              <h3 className="text-sm font-medium">
                {account.label.includes("@") ? `Account ${index + 1}` : account.label}
              </h3>
              {notice ? (
                <p className="text-sm text-muted-foreground">{notice}</p>
              ) : (
                <LimitWindows
                  compact
                  driver={account.driver}
                  windows={account.limits.windows}
                  now={now}
                />
              )}
              {credit && account.limits.resetCredits && (
                <ResetCredits
                  environmentId={environmentId}
                  input={credit}
                  credits={account.limits.resetCredits}
                  now={now}
                />
              )}
            </section>
          );
        })}
        {[...new Set(report.notices)].map((notice) => (
          <p key={notice} className="mt-2 text-sm text-muted-foreground">
            {notice}
          </p>
        ))}
      </DialogPopup>
    </Dialog>
  );
}

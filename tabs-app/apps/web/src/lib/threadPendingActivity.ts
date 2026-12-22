import type { OrchestrationThreadActivity } from "@tabs/contracts";
import { derivePendingApprovals, derivePendingUserInputs } from "../session-logic";

interface PendingActivity {
  readonly hasApproval: boolean;
  readonly hasInput: boolean;
}

const none: PendingActivity = { hasApproval: false, hasInput: false };
const snapshots = new WeakMap<readonly OrchestrationThreadActivity[], PendingActivity>();

/** The read model replaces activity arrays when an event changes. Share only
 * request flags across views, allowing old snapshots to be garbage collected. */
export function threadPendingActivity(
  activities: readonly OrchestrationThreadActivity[] | undefined,
): PendingActivity {
  if (!activities?.length) return none;
  const cached = snapshots.get(activities);
  if (cached) return cached;

  // Sort only events consumed by each request reducer. Keep the reducers
  // authoritative for payload validation, ordering and stale responses.
  let approvals: OrchestrationThreadActivity[] | undefined;
  let inputs: OrchestrationThreadActivity[] | undefined;
  for (const activity of activities) {
    switch (activity.kind) {
      case "approval.requested":
      case "approval.resolved":
      case "provider.approval.respond.failed":
        (approvals ??= []).push(activity);
        break;
      case "user-input.requested":
      case "user-input.resolved":
      case "provider.user-input.respond.failed":
        (inputs ??= []).push(activity);
        break;
    }
  }
  const flags =
    approvals || inputs
      ? {
          hasApproval: approvals !== undefined && derivePendingApprovals(approvals).length > 0,
          hasInput: inputs !== undefined && derivePendingUserInputs(inputs).length > 0,
        }
      : none;
  snapshots.set(activities, flags);
  return flags;
}

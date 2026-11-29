import type { RelayItem, RelayItemId } from "@tabs/contracts";
import { useEffect } from "react";

import { toastManager } from "~/components/ui/toast";
import { ensureNativeApi } from "~/nativeApi";
import { buildDoneOp, buildRescheduleOp, type RelayNotebookApi } from "./relayCommands";
import { RelayToastChoices } from "./relayFeedback";

const SNOOZE_MS = 3_600_000;
/** Reminders already toasted by this client session. */
const shownThisSession = new Set<string>();

function showReminder(item: RelayItem, api: RelayNotebookApi): void {
  let toastId: ReturnType<typeof toastManager.add> | null = null;
  const finish = (action: () => Promise<unknown>, title: string) => {
    if (toastId !== null) toastManager.close(toastId);
    action().then(
      () => toastManager.add({ type: "info", title }),
      (cause) =>
        toastManager.add({
          type: "error",
          title: "Could not update Relay",
          description: cause instanceof Error ? cause.message : String(cause),
        }),
    );
  };
  toastId = toastManager.add({
    type: "info",
    title: item.title,
    description: (
      <RelayToastChoices
        choices={[
          {
            label: "Snooze 1 h",
            run: () =>
              finish(
                () => api.apply({ ops: [buildRescheduleOp(item.id, Date.now() + SNOOZE_MS)] }),
                "Snoozed for an hour",
              ),
          },
        ]}
      />
    ),
    // A reminder stays until you answer it.
    timeout: 0,
    data: { interactive: true },
    actionProps: {
      children: "Done",
      onClick: () => finish(() => api.apply({ ops: [buildDoneOp(item.id)] }), "Marked done"),
    },
  });
}

/** Toasts each reminder Relay delivers, once per client session. Mounted once at the app root. */
export function RelayReminderToasts() {
  useEffect(() => {
    let api: ReturnType<typeof ensureNativeApi>["relayNotebook"];
    try {
      api = ensureNativeApi().relayNotebook;
    } catch {
      return;
    }
    return api.subscribe(
      (snapshot) => {
        for (const id of snapshot.fired as ReadonlyArray<RelayItemId>) {
          if (shownThisSession.has(id)) continue;
          shownThisSession.add(id);
          const item = snapshot.items.find((entry) => entry.id === id);
          if (item && item.status === "open") showReminder(item, api);
        }
      },
      () => undefined,
    );
  }, []);
  return null;
}

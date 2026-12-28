import type { EnvironmentId, ThreadHandoffRequestRecord } from "@tabs/contracts";

export type HandoffRequestDisplay =
  | { readonly kind: "pending" }
  /** Inherited by a fork: only the thread that asked can move. */
  | { readonly kind: "pending-elsewhere"; readonly label: string }
  | { readonly kind: "answered"; readonly accepted: boolean; readonly label: string };

export function handoffRequestDisplay(
  item: Pick<ThreadHandoffRequestRecord, "handoffStatus" | "acceptedLabel">,
  visibility: "local" | "inherited" | "synthetic",
): HandoffRequestDisplay {
  switch (item.handoffStatus) {
    case "pending":
      return visibility === "local"
        ? { kind: "pending" }
        : { kind: "pending-elsewhere", label: "Waiting in the original thread" };
    case "accepted":
      return {
        kind: "answered",
        accepted: true,
        label: item.acceptedLabel === undefined ? "Accepted" : `Accepted for ${item.acceptedLabel}`,
      };
    case "declined":
      return { kind: "answered", accepted: false, label: "Declined" };
    case "cancelled":
      return { kind: "answered", accepted: false, label: "Closed" };
  }
}

/**
 * The machine the card starts on: the user's pick, else the agent's suggestion, while it can
 * take the thread. With neither the choice starts blank.
 */
export const handoffRequestTarget = <
  Option extends {
    readonly environmentId: EnvironmentId;
    readonly reason: string | null;
    readonly projectSelectionRequired?: boolean;
  },
>(
  options: ReadonlyArray<Option>,
  wanted: EnvironmentId | null | undefined,
): Option | undefined =>
  options.find(
    (option) =>
      option.environmentId === wanted &&
      (option.reason === null || option.projectSelectionRequired),
  );

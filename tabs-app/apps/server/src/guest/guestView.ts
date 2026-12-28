import type {
  OrchestrationV2AppThread,
  OrchestrationV2ProjectedTurnItem,
  ServerProvider,
} from "@tabs/contracts";

export interface GuestThreadModel {
  readonly driver: ServerProvider["driver"] | null;
  readonly name: string;
  readonly shortName?: string;
  readonly subProvider?: string;
}

export interface GuestShareView {
  readonly shareId: string;
  readonly title: string;
  readonly guestName: string;
  readonly expiresAt: string;
  readonly messages: ReadonlyArray<{
    readonly id: string;
    readonly text: string;
    readonly status: "pending" | "sent" | "dismissed";
    readonly submittedAt: string;
  }>;
  readonly transcript: ReadonlyArray<{
    readonly id: string;
    readonly role: "guest" | "owner" | "assistant";
    readonly text: string;
  }>;
  readonly model: GuestThreadModel;
}

export function guestThreadModel(
  selection: OrchestrationV2AppThread["modelSelection"],
  providers: ReadonlyArray<Pick<ServerProvider, "instanceId" | "driver" | "models">>,
): GuestThreadModel {
  const provider = providers.find((candidate) => candidate.instanceId === selection.instanceId);
  const model = provider?.models.find((candidate) => candidate.slug === selection.model);
  return {
    driver: provider?.driver ?? null,
    name: model?.name ?? selection.model,
    ...(model?.shortName === undefined ? {} : { shortName: model.shortName }),
    ...(model?.subProvider === undefined ? {} : { subProvider: model.subProvider }),
  };
}

export function guestShareView(
  thread: OrchestrationV2AppThread,
  model: GuestThreadModel,
  visibleTurnItems: ReadonlyArray<OrchestrationV2ProjectedTurnItem> = [],
): GuestShareView | null {
  const share = thread.guestShare;
  if (!share || share.guestName === null) return null;
  return {
    shareId: share.id,
    title: thread.title,
    guestName: share.guestName,
    expiresAt: share.expiresAt,
    messages: share.messages.map(({ id, text, status, submittedAt }) => ({
      id,
      text,
      status,
      submittedAt,
    })),
    transcript: visibleTurnItems.flatMap((row): GuestShareView["transcript"] => {
      const { item } = row;
      if (item.type === "assistant_message")
        return [{ id: item.id, role: "assistant" as const, text: item.text }];
      if (item.type !== "user_message") return [];
      return [
        {
          id: item.id,
          role: item.context?.guest === undefined ? ("owner" as const) : ("guest" as const),
          text: item.text,
        },
      ];
    }),
    model,
  };
}

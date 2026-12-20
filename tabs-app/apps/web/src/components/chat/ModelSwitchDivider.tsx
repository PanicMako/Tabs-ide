import type { ModelSelection, ServerProvider } from "@tabs/contracts";
import {
  humanizeProviderSlug,
  resolveProviderInstanceDisplayName,
} from "@tabs/client-runtime/state/provider-instance-display";
import {
  resolveModelEffort,
  resolveModelSwitchChange,
} from "@tabs/client-runtime/state/thread-model-history";
import { useT } from "~/i18n/I18nProvider";
import type { ChatMessage } from "../../types";
import { resolveProviderIcon } from "../providerIcons";

export function timelineProviderDetails(
  provider: ServerProvider | undefined,
  selection: ModelSelection | undefined,
  fallbackId?: string,
) {
  const account = provider
    ? resolveProviderInstanceDisplayName(provider)
    : humanizeProviderSlug(selection?.instanceId ?? fallbackId ?? "Agent");
  const model =
    provider?.models.find((entry) => entry.slug === selection?.model)?.name ?? selection?.model;
  const effort = selection && resolveModelEffort(selection, provider)?.label;
  return { account, model, title: [account, model, effort].filter(Boolean).join(" · ") };
}

/** A divider belongs to its prompt, so paging or windowing cannot split the two. */
export function ModelSwitchDivider({
  message,
  providers,
}: {
  message: Pick<ChatMessage, "modelSwitch" | "contextHandoff" | "freshContext">;
  providers: readonly ServerProvider[];
}) {
  const t = useT();
  const change = message.modelSwitch;
  const delta = change && resolveModelSwitchChange(change, providers);
  const fresh = message.freshContext ? t("Fresh session started") : undefined;
  if (!change || !delta) {
    return fresh ? <p className="mb-3 text-center text-xs text-muted-foreground">{fresh}</p> : null;
  }
  const source = providers.find((entry) => entry.instanceId === change.from.instanceId);
  const target = providers.find((entry) => entry.instanceId === change.to.instanceId);
  const before = timelineProviderDetails(source, change.from);
  const after = timelineProviderDetails(target, change.to);
  const FromIcon = resolveProviderIcon(change.from.instanceId, source?.driver);
  const ToIcon = resolveProviderIcon(change.to.instanceId, target?.driver);
  const sameName = before.account === after.account;
  const label = (details: typeof before, selection: ModelSelection, effort?: string) => {
    if (delta.accountChanged) {
      return sameName ? `${details.account} (${selection.instanceId})` : details.account;
    }
    const model = before.model === after.model ? selection.model : details.model;
    return [model, effort].filter(Boolean).join(" · ");
  };
  const caption =
    !delta.accountChanged && !delta.modelChanged && delta.effort
      ? t("Effort changed from {from} to {to}", delta.effort)
      : t("Switched from {from} to {to}", {
          from: label(before, change.from, delta.effort?.from),
          to: label(after, change.to, delta.effort?.to),
        });
  const text = [fresh, caption].filter(Boolean).join(" · ");
  const title = [
    before.title + " → " + after.title,
    fresh ?? (message.contextHandoff ? t("Conversation context carried over") : undefined),
  ]
    .filter(Boolean)
    .join("\n");
  return (
    <div
      role="separator"
      data-model-switch=""
      aria-label={text}
      aria-description={title}
      title={title}
      className="conv-meta mb-4 flex min-w-0 items-center justify-center gap-2.5 text-[11px] leading-4 text-muted-foreground"
    >
      <span aria-hidden="true" className="h-px flex-1 bg-border/70" />
      <span className="flex min-w-0 items-center gap-1.5">
        {delta.accountChanged && (
          <FromIcon aria-hidden="true" className="size-3 shrink-0 opacity-70" />
        )}
        <span className="line-clamp-2 min-w-0 text-center [overflow-wrap:anywhere]">{text}</span>
        <ToIcon aria-hidden="true" className="size-3 shrink-0" />
      </span>
      <span aria-hidden="true" className="h-px flex-1 bg-border/70" />
    </div>
  );
}

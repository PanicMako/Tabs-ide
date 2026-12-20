import type { ModelSelection, ServerProvider } from "@tabs/contracts";
import { resolveProviderInstanceDisplayName } from "@tabs/client-runtime/state/provider-instance-display";
import { XIcon } from "lucide-react";
import { resolveProviderIcon } from "../providerIcons";
import type { MultipleModelDraft } from "./multipleModelDraft";

export function modelTargetName(selection: ModelSelection, providers: readonly ServerProvider[]) {
  const account = providers.find((provider) => provider.instanceId === selection.instanceId);
  const label = account ? resolveProviderInstanceDisplayName(account) : selection.instanceId;
  const model = account?.models.find((entry) => entry.slug === selection.model);
  return { label, name: model?.name ?? selection.model, driver: account?.driver };
}

export function MultipleModelStrip({
  draft,
  providers,
  onRemove,
}: {
  draft: MultipleModelDraft;
  providers: readonly ServerProvider[];
  onRemove: (target: ModelSelection) => void;
}) {
  return (
    <div
      role="group"
      aria-label="Models for separate worktrees"
      className="flex min-w-0 flex-wrap items-center gap-1.5 px-3 pt-2 text-xs"
    >
      <span className="mr-0.5 text-muted-foreground">
        {draft.busy ? "Starting" : draft.retries.length ? "Retry" : "Run with"}
      </span>
      {draft.selections.map((selection) => {
        const { label, name, driver } = modelTargetName(selection, providers);
        const Icon = resolveProviderIcon(selection.instanceId, driver);
        const title = name + " · " + label;
        return (
          <button
            type="button"
            key={JSON.stringify([selection.instanceId, selection.model])}
            title={title}
            aria-label={"Remove " + title}
            disabled={draft.busy}
            className="group flex h-6 min-w-0 max-w-full cursor-pointer items-center gap-1.5 rounded-full border border-border/60 bg-muted/50 pr-1.5 pl-2 text-foreground transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-wait"
            onClick={() => onRemove(selection)}
          >
            <Icon aria-hidden="true" className="size-3 shrink-0 opacity-80" />
            <span className="truncate">{name}</span>
            <span className="max-w-36 truncate text-muted-foreground">{label}</span>
            <XIcon
              aria-hidden="true"
              className="size-3 shrink-0 text-muted-foreground group-hover:text-foreground"
            />
          </button>
        );
      })}
    </div>
  );
}

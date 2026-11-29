/**
 * Pure rules for the extension notebook bridge (`tabsExtension.notebook`, capability
 * `agent-notebook`). The desktop host and the server broker share them so the limits and the
 * project scoping cannot drift apart. An extension never names a project: every call is bound to
 * the active Tabs project, and Relay items with no project (personal items) are visible too.
 */
import type {
  ModelSelection,
  ProjectId,
  RelayItem,
  RelayNotebookSnapshot,
  RelayOp,
  ServerProvider,
} from "@tabs/contracts";

import { curateModels, SHORTLIST_LIMIT } from "./modelCuration.ts";

export const EXTENSION_NOTEBOOK_MAX_OPS = 100;
export const EXTENSION_NOTEBOOK_MAX_TEXT = 8_000;

export const EXTENSION_NOTEBOOK_PATHS = {
  list: "/internal/extension-notebook/list",
  apply: "/internal/extension-notebook/apply",
  models: "/internal/extension-notebook/models",
  delegate: "/internal/extension-notebook/delegate",
} as const;

export type ExtensionNotebookKind = keyof typeof EXTENSION_NOTEBOOK_PATHS;

export interface ExtensionNotebookModel {
  readonly id: string;
  readonly label: string;
  readonly group: string;
  readonly selection: ModelSelection;
}

export const relayItemInScope = (
  item: { readonly projectId: string | null },
  projectId: string,
): boolean => item.projectId === null || item.projectId === projectId;

/** Only the active project's items and the personal ones; `fired` is cut to match. */
export function scopeRelaySnapshot(
  snapshot: RelayNotebookSnapshot,
  projectId: string,
): RelayNotebookSnapshot {
  const items = snapshot.items.filter((item) => relayItemInScope(item, projectId));
  const ids = new Set<string>(items.map((item) => item.id));
  return { items, fired: snapshot.fired.filter((id) => ids.has(id)) };
}

const OUT_OF_SCOPE = "That Relay item is not available in this project.";

/**
 * The first reason `ops` may not run for `projectId`, or null. `items` is the whole notebook, so
 * an id that is missing and an id in another project look the same to the extension.
 */
export function relayOpsScopeViolation(
  ops: ReadonlyArray<RelayOp>,
  items: ReadonlyArray<Pick<RelayItem, "id" | "projectId">>,
  projectId: string,
): string | null {
  if (ops.length > EXTENSION_NOTEBOOK_MAX_OPS) {
    return `At most ${EXTENSION_NOTEBOOK_MAX_OPS} Relay changes per call.`;
  }
  const byId = new Map(items.map((item) => [item.id as string, item]));
  const visible = (id: string): boolean => {
    const known = byId.get(id);
    return known !== undefined && relayItemInScope(known, projectId);
  };
  for (const op of ops) {
    switch (op.op) {
      case "create":
        if (op.projectId !== undefined && !relayItemInScope({ projectId: op.projectId }, projectId))
          return "Relay items can only be created in this project.";
        break;
      case "update":
      case "delete":
        if (!visible(op.id)) return OUT_OF_SCOPE;
        break;
      case "restore": {
        if (!relayItemInScope(op.item, projectId)) {
          return "Relay items can only be created in this project.";
        }
        if (byId.has(op.item.id) && !visible(op.item.id)) return OUT_OF_SCOPE;
        break;
      }
    }
  }
  return null;
}

/** "Relay: <first words>" for the thread a delegated task starts. */
export function relayDelegateTitle(text: string): string {
  const words = text.trim().split(/\s+/).filter(Boolean);
  const head = words.slice(0, 8).join(" ");
  const title = `Relay: ${head}${words.length > 8 ? "…" : ""}`;
  return title.length > 80 ? `${title.slice(0, 79)}…` : title;
}

/**
 * The short, curated model list the Fused model picker would open with: per ready provider
 * instance, the newest model of each family (at most `SHORTLIST_LIMIT`), plus the default model
 * and the user's own default selection. Aliases, legacy models and custom entries are left out.
 */
export function curateExtensionModels(
  providers: ReadonlyArray<ServerProvider>,
  defaultSelection: ModelSelection | null,
): ReadonlyArray<ExtensionNotebookModel> {
  const result: ExtensionNotebookModel[] = [];
  for (const provider of providers) {
    if (
      !provider.enabled ||
      !provider.installed ||
      provider.availability === "unavailable" ||
      provider.status === "disabled" ||
      provider.status === "error" ||
      provider.auth.status === "unauthenticated"
    ) {
      continue;
    }
    const group = provider.displayName?.trim() || provider.instanceId;
    const keep = (model: { readonly slug: string; readonly isDefault?: boolean | undefined }) =>
      model.isDefault === true ||
      (defaultSelection?.instanceId === provider.instanceId &&
        defaultSelection.model === model.slug);
    const candidates = provider.models.filter((model) => !model.isLegacy);
    const { shown } = curateModels(candidates, keep, SHORTLIST_LIMIT);
    for (const model of shown) {
      result.push({
        id: `${provider.instanceId}:${model.slug}`,
        label: model.shortName?.trim() || model.name,
        group,
        selection: { instanceId: provider.instanceId, model: model.slug },
      });
    }
  }
  return result;
}

/** Relay ships with Tabs, so its notebook bridge starts on for every project. */
export const FIRST_PARTY_NOTEBOOK_EXTENSION_ID = "panicmako.relay";

/**
 * Whether an extension may use the agent notebook in a project. An explicit grant always works.
 * The first-party Relay extension is also on wherever nobody has turned it off.
 */
export function agentNotebookAllowed(
  extensionId: string,
  assignment: {
    readonly agentNotebookGrantedProjectIds?: ReadonlyArray<string> | undefined;
    readonly agentNotebookDeniedProjectIds?: ReadonlyArray<string> | undefined;
  },
  projectId: string,
): boolean {
  if (assignment.agentNotebookGrantedProjectIds?.includes(projectId)) return true;
  return (
    extensionId === FIRST_PARTY_NOTEBOOK_EXTENSION_ID &&
    !assignment.agentNotebookDeniedProjectIds?.includes(projectId)
  );
}

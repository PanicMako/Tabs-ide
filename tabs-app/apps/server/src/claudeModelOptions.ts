import type { ModelSelection } from "@tabs/contracts";
import {
  getModelSelectionStringOptionValue,
  getProviderOptionDescriptors,
  resolvePromptInjectedEffort,
} from "@tabs/shared/model";

import {
  BUNDLED_CLAUDE_MODEL_CATALOG,
  getClaudeCatalogModelCapabilities,
  isClaudeCatalogUltracodeEffort,
  normalizeClaudeCatalogEffort,
  resolveClaudeCatalogApiModelId,
  resolveClaudeCatalogEffort,
  type ClaudeModelCatalog,
} from "./provider/ClaudeModelCatalog.ts";

export interface CompiledClaudeModelSelection {
  readonly apiModelId: string;
  readonly effort: string | undefined;
  readonly promptEffort: string | undefined;
  readonly settings: Readonly<Record<string, boolean>>;
  readonly queryIdentity: string;
}

/** Compile every Claude model option at the provider boundary. */
export function compileClaudeModelSelection(
  selection: ModelSelection,
  catalog: ClaudeModelCatalog = BUNDLED_CLAUDE_MODEL_CATALOG,
): CompiledClaudeModelSelection {
  const capabilities = getClaudeCatalogModelCapabilities(catalog, selection.model);
  const descriptors = getProviderOptionDescriptors({
    caps: capabilities,
    selections: selection.options,
  });
  const booleanOption = (id: string, fallback?: boolean) => {
    const descriptor = descriptors.find((option) => option.id === id);
    return descriptor?.type === "boolean" ? (descriptor.currentValue ?? fallback) : undefined;
  };
  const rawEffort = getModelSelectionStringOptionValue(selection, "effort");
  const promptEffort = resolvePromptInjectedEffort(capabilities, rawEffort) ?? undefined;
  const resolvedEffort = resolveClaudeCatalogEffort(
    catalog,
    selection.model,
    promptEffort ? undefined : rawEffort,
  );
  const effort = normalizeClaudeCatalogEffort(catalog, resolvedEffort, selection.model);
  const fastMode = booleanOption("fastMode", false);
  const thinking = booleanOption("thinking");
  const ultracodeToggle = descriptors.find((descriptor) => descriptor.id === "ultracode");
  const ultracode =
    ultracodeToggle?.type === "boolean"
      ? ultracodeToggle.currentValue
      : isClaudeCatalogUltracodeEffort(resolvedEffort)
        ? true
        : undefined;
  const settings = {
    ...(typeof thinking === "boolean" ? { alwaysThinkingEnabled: thinking } : {}),
    ...(typeof fastMode === "boolean" ? { fastMode } : {}),
    ...(typeof ultracode === "boolean" ? { ultracode } : {}),
  };
  const apiModelId = resolveClaudeCatalogApiModelId(catalog, selection);
  return {
    apiModelId,
    effort,
    promptEffort,
    settings,
    queryIdentity: JSON.stringify({ apiModelId, effort: effort ?? null, settings }),
  };
}

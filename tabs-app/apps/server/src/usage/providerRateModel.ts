// Adapted from T3 Code, copyright (c) 2026 T3 Tools Inc. (MIT).
import type { UsageProviderKind } from "@tabs/contracts";
/**
 * Maps Cursor's tiered names (`cursor-grok-4.6-high-fast`,
 * `claude-fable-5-1-thinking-high`) to the base model's rate-table key.
 * Grok resolves through xAI's first-party entry, which has no bare alias.
 */
export function cursorRateModel(model: string): string {
  const base = model
    .replace(/^cursor-/, "")
    .replace(/(?:-thinking)?(?:-(?:none|minimal|low|medium|high|xhigh|max))?(?:-fast)?$/, "");
  return base.startsWith("grok-") ? `xai/${base}` : base;
}

// Effort and routing variants share the base model's price. `-h` is
// Gemini-only: LiteLLM prices other `-h` ids (e.g. glm-4.7-h) separately.
export const antigravityRateModel = (model: string) => {
  const base =
    model.startsWith("gemini-") && /-[bh]$/.test(model)
      ? model.slice(0, -2)
      : model.replace(
          /-(?:extra-low|low|medium|high|tiered|control|thinking|agent|orchestrator|trial|n|r)$/,
          "",
        );
  return /^gemini-3-flash-(?:agent(?:-[ab])?|[ab])$/.test(model)
    ? "gemini-3.5-flash"
    : model === "gemini-3.7-flash-safety-le"
      ? "gemini-3.7-flash"
      : model === "gemini-pro-orchestrator-neon"
        ? "gemini-4-neon"
        : model === "gemini-pro-orchestrator-argon" || model === "gemini-pro-orchestrator-g1-pro"
          ? "gemini-4-argon"
          : model === "gemini-pro-orchestrator"
            ? "gemini-4-carbon"
            : base === "gemini-3-flash"
              ? "gemini-3-flash-preview"
              : base;
};

export function providerRateModel(provider: UsageProviderKind, model: string) {
  switch (provider) {
    case "cursor":
      return cursorRateModel(model);
    case "antigravity":
      return antigravityRateModel(model);
    case "pi":
      return model.slice(model.indexOf("/") + 1);
    default:
      return model;
  }
}

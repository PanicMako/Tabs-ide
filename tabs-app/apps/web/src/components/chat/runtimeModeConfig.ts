import type { ProviderRuntimeModeLimit, RuntimeMode } from "@tabs/contracts";
import { effectiveRuntimeMode } from "@tabs/client-runtime/state/runtime-mode-limits";
import { m, msg, type MessageResolver } from "~/i18n/messages";
import { runtimeModeExceeds } from "@tabs/shared/serverSettings";
import {
  type LucideIcon,
  LockIcon,
  PenLineIcon,
  ShieldCheckIcon,
  ShieldOffIcon,
} from "lucide-react";

export const runtimeModeConfig: Record<
  RuntimeMode,
  { label: string; description: string; icon: LucideIcon }
> = {
  "approval-required": {
    label: msg("Supervised"),
    description: msg("Ask before commands and file changes."),
    icon: LockIcon,
  },
  "auto-accept-edits": {
    label: msg("Auto-accept edits"),
    description: msg("Auto-approve edits, ask before other actions."),
    icon: PenLineIcon,
  },
  auto: {
    label: msg("Auto"),
    description: msg("Supported providers approve routine actions; others still ask."),
    icon: ShieldCheckIcon,
  },
  "full-access": {
    label: msg("Full access"),
    description: msg("Allow commands and edits without prompts."),
    // An open lock reads like a closed one at small sizes; a crossed shield does not.
    icon: ShieldOffIcon,
  },
};

export type RuntimeModeRestrictions = {
  readonly limits: ReadonlyArray<ProviderRuntimeModeLimit>;
  readonly onOpen?: () => void;
};

export function permissionPresentation(mode: RuntimeMode, restrictions?: RuntimeModeRestrictions) {
  const limits = restrictions?.limits ?? [];
  const reason = limits.find((limit) => limit.mode === mode)?.reason;
  const message =
    reason === "managed-settings"
      ? msg("Disabled by your organization's Claude settings.")
      : reason === "user-settings"
        ? msg("Disabled in this Claude account's settings.")
        : reason === "project-settings"
          ? msg("Disabled by this project's Claude settings.")
          : reason === "settings"
            ? msg("Unavailable. Check Claude's permission settings.")
            : undefined;
  return { message, effective: effectiveRuntimeMode(mode, limits) };
}

export const runtimeModeOptions = Object.keys(runtimeModeConfig) as RuntimeMode[];

/** Each worktree applies its own restrictions. Offer the union for mixed sends. */
export function draftSupportedRuntimeModes(
  active: ReadonlyArray<RuntimeMode> | undefined,
  targets: ReadonlyArray<{ readonly instanceId: string }> | undefined,
  providers: ReadonlyArray<{
    readonly instanceId: string;
    readonly supportedRuntimeModes?: ReadonlyArray<RuntimeMode> | undefined;
  }>,
) {
  if (!targets?.length) return active;
  const choices = targets.map(
    ({ instanceId }) => providers.find((p) => p.instanceId === instanceId)?.supportedRuntimeModes,
  );
  if (choices.some((modes) => !modes?.length)) return undefined;
  return runtimeModeOptions.filter((mode) => choices.some((modes) => modes?.includes(mode)));
}

/** The modes a provider supports (all when it reports none) and the mode a thread really runs in. */
export function resolveCompatibleRuntimeMode(
  runtimeMode: RuntimeMode,
  supportedRuntimeModes: ReadonlyArray<RuntimeMode> | undefined,
  maxRuntimeMode?: RuntimeMode,
) {
  const modes =
    supportedRuntimeModes && supportedRuntimeModes.length > 0
      ? runtimeModeOptions.filter((mode) => supportedRuntimeModes.includes(mode))
      : runtimeModeOptions;
  const restricted = modes.filter((mode) => !runtimeModeExceeds(mode, maxRuntimeMode));
  return {
    modes:
      maxRuntimeMode !== undefined && restricted.length === 0
        ? ["approval-required" as const]
        : restricted,
    mode:
      runtimeModeExceeds(runtimeMode, maxRuntimeMode) || modes.includes(runtimeMode)
        ? runtimeMode
        : modes.includes("approval-required")
          ? ("approval-required" as const)
          : runtimeMode,
  };
}

// Some ACP providers hide the toggle while negotiating Plan through their native mode.
// Only these drivers reject a dedicated Plan request at session open and turn start.
export function planRestriction(
  activeDriver: string | undefined,
  targets?: ReadonlyArray<{ readonly instanceId: string }>,
  providers?: ReadonlyArray<{ readonly instanceId: string; readonly driver: string }>,
  translate: MessageResolver = m,
): string | undefined {
  const drivers = targets?.length
    ? targets.map(
        ({ instanceId }) =>
          providers?.find((p) => p.instanceId === instanceId)?.driver ?? instanceId,
      )
    : [activeDriver];
  const driver = drivers.find((name) => name === "pi" || name === "muse");
  if (!driver) return undefined;
  return translate(msg("{provider} can’t run in Plan mode. Choose Build or another model."), {
    provider: driver === "pi" ? "Pi" : "Muse",
  });
}

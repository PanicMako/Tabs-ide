import {
  AntigravitySettings,
  ClaudeSettings,
  CodexSettings,
  CursorSettings,
  GrokSettings,
  FxSettings,
  KiroSettings,
  OpenCodeSettings,
  CopilotSettings,
  DroidSettings,
  KiloSettings,
  OpenRouterSettings,
  MuseSettings,
  PiSettings,
  ProviderDriverKind,
} from "@tabs/contracts";
import type * as Schema from "effect/Schema";
import {
  AntigravityIcon,
  ClaudeAI,
  CursorIcon,
  GrokIcon,
  FxIcon,
  KiroIcon,
  type Icon,
  OpenAI,
  OpenCodeIcon,
  CopilotIcon,
  DroidIcon,
  KiloIcon,
  OpenRouterIcon,
  MuseIcon,
  PiIcon,
} from "../Icons";

type ProviderSettingsSchema = {
  readonly fields: Readonly<Record<string, Schema.Top>>;
} & Schema.Top;

/**
 * Browser-safe provider definition. This is deliberately shaped like the
 * future provider package client export: the core web app gets a schema with
 * field annotations plus provider-level presentation metadata, then renders
 * settings generically.
 */
export interface ProviderClientDefinition {
  readonly value: ProviderDriverKind;
  readonly label: string;
  readonly icon: Icon;
  readonly settingsSchema: ProviderSettingsSchema;
  readonly badgeLabel?: string;
}

const PROVIDER_CLIENT_DEFINITIONS: readonly ProviderClientDefinition[] = [
  {
    value: ProviderDriverKind.make("codex"),
    label: "Codex",
    icon: OpenAI,
    settingsSchema: CodexSettings as unknown as ProviderSettingsSchema,
  },
  {
    value: ProviderDriverKind.make("claudeAgent"),
    label: "Claude",
    icon: ClaudeAI,
    settingsSchema: ClaudeSettings as unknown as ProviderSettingsSchema,
  },
  {
    value: ProviderDriverKind.make("cursor"),
    label: "Cursor",
    icon: CursorIcon,
    badgeLabel: "Early Access",
    settingsSchema: CursorSettings as unknown as ProviderSettingsSchema,
  },
  {
    value: ProviderDriverKind.make("grok"),
    label: "Grok",
    icon: GrokIcon,
    badgeLabel: "Early Access",
    settingsSchema: GrokSettings as unknown as ProviderSettingsSchema,
  },
  {
    value: ProviderDriverKind.make("fx"),
    label: "fx",
    icon: FxIcon,
    settingsSchema: FxSettings as unknown as ProviderSettingsSchema,
  },
  {
    value: ProviderDriverKind.make("kiro"),
    label: "Kiro",
    icon: KiroIcon,
    badgeLabel: "Early Access",
    settingsSchema: KiroSettings as unknown as ProviderSettingsSchema,
  },
  {
    value: ProviderDriverKind.make("opencode"),
    label: "OpenCode",
    icon: OpenCodeIcon,
    settingsSchema: OpenCodeSettings as unknown as ProviderSettingsSchema,
  },
  {
    value: ProviderDriverKind.make("copilot"),
    label: "GitHub Copilot",
    icon: CopilotIcon,
    settingsSchema: CopilotSettings,
  },
  {
    value: ProviderDriverKind.make("droid"),
    label: "Droid",
    icon: DroidIcon,
    settingsSchema: DroidSettings,
  },
  {
    value: ProviderDriverKind.make("kilo"),
    label: "Kilo",
    icon: KiloIcon,
    settingsSchema: KiloSettings,
  },
  {
    value: ProviderDriverKind.make("openrouter"),
    label: "OpenRouter",
    icon: OpenRouterIcon,
    settingsSchema: OpenRouterSettings,
  },
  {
    value: ProviderDriverKind.make("muse"),
    label: "Muse Code",
    icon: MuseIcon,
    settingsSchema: MuseSettings,
  },
  { value: ProviderDriverKind.make("pi"), label: "Pi", icon: PiIcon, settingsSchema: PiSettings },
  {
    value: ProviderDriverKind.make("antigravity"),
    label: "Antigravity",
    icon: AntigravityIcon,
    settingsSchema: AntigravitySettings as unknown as ProviderSettingsSchema,
  },
];

const PROVIDER_CLIENT_DEFINITION_BY_VALUE: Partial<
  Record<ProviderDriverKind, ProviderClientDefinition>
> = Object.fromEntries(
  PROVIDER_CLIENT_DEFINITIONS.map((definition) => [definition.value, definition]),
);

export const DRIVER_OPTIONS = PROVIDER_CLIENT_DEFINITIONS;
export const DRIVER_OPTION_BY_VALUE = PROVIDER_CLIENT_DEFINITION_BY_VALUE;
export type DriverOption = ProviderClientDefinition;

/**
 * Look up the driver metadata for an instance's `driver` field. Accepts
 * Returns `undefined` for fork / unknown drivers so callers can decide how
 * to render them — typically by falling back to a generic card.
 */
export function getDriverOption(driver: ProviderDriverKind | undefined): DriverOption | undefined {
  if (driver === undefined) return undefined;
  return Object.hasOwn(PROVIDER_CLIENT_DEFINITION_BY_VALUE, driver)
    ? PROVIDER_CLIENT_DEFINITION_BY_VALUE[driver]
    : undefined;
}

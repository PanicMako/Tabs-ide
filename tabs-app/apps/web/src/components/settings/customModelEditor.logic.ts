// Adapted from T3 Code, copyright (c) 2026 T3 Tools Inc. (MIT).
import {
  type ModelCapabilities,
  type CustomModelSetting,
  type ServerProviderModel,
  providerAccountSchema,
  ProviderDriverKind,
  type ProviderOptionDescriptor,
} from "@tabs/contracts";
import {
  type CustomModelDefinition,
  createModelCapabilities,
  toCustomModelSetting,
  readCustomModelEntries,
} from "@tabs/shared/model";
import { MAX_CUSTOM_MODEL_LENGTH } from "../../modelSelection";

export interface EditorChoice {
  readonly key: string;
  readonly id: string;
  readonly label: string;
  readonly isDefault: boolean;
  readonly description?: string | undefined;
}

export interface EditorDescriptor {
  readonly key: string;
  readonly type: "select" | "boolean";
  readonly id: string;
  readonly label: string;
  readonly choices: ReadonlyArray<EditorChoice>;
  readonly role?: "reasoning";
  readonly currentBooleanValue?: boolean | undefined;
  readonly description?: string | undefined;
}

export interface CustomModelDraft {
  readonly slug: string;
  readonly name: string;
  readonly descriptors: ReadonlyArray<EditorDescriptor>;
}

export interface DescriptorPreset {
  readonly id: string;
  readonly label: string;
  readonly type: "select" | "boolean";
  readonly choices?: ReadonlyArray<{ id: string; label: string; isDefault?: boolean }>;
}

const EFFORT_CHOICES = [
  { id: "low", label: "Low" },
  { id: "medium", label: "Medium", isDefault: true },
  { id: "high", label: "High" },
  { id: "xhigh", label: "Extra High" },
] as const;

export const DESCRIPTOR_PRESETS_BY_KIND: Partial<
  Record<ProviderDriverKind, ReadonlyArray<DescriptorPreset>>
> = {
  [ProviderDriverKind.make("codex")]: [
    {
      id: "reasoningEffort",
      label: "Reasoning",
      type: "select",
      choices: EFFORT_CHOICES,
    },
    {
      id: "serviceTier",
      label: "Speed",
      type: "select",
      choices: [
        { id: "default", label: "Standard", isDefault: true },
        { id: "fast", label: "Fast" },
      ],
    },
  ],
  [ProviderDriverKind.make("claudeAgent")]: [
    {
      id: "effort",
      label: "Reasoning",
      type: "select",
      choices: [
        { id: "low", label: "Low" },
        { id: "medium", label: "Medium" },
        { id: "high", label: "High", isDefault: true },
        { id: "xhigh", label: "Extra High" },
        { id: "max", label: "Max" },
      ],
    },
    { id: "fastMode", label: "Fast Mode", type: "boolean" },
    { id: "thinking", label: "Thinking", type: "boolean" },
  ],
  [ProviderDriverKind.make("cursor")]: [
    {
      id: "reasoning",
      label: "Reasoning",
      type: "select",
      choices: EFFORT_CHOICES,
    },
    { id: "fastMode", label: "Fast Mode", type: "boolean" },
    { id: "thinking", label: "Thinking", type: "boolean" },
  ],
  [ProviderDriverKind.make("pi")]: [
    {
      id: "thinking",
      label: "Thinking",
      type: "select",
      choices: [
        { id: "off", label: "Off" },
        { id: "minimal", label: "Minimal" },
        { id: "low", label: "Low" },
        { id: "medium", label: "Medium", isDefault: true },
        { id: "high", label: "High" },
        { id: "xhigh", label: "Extra High" },
        { id: "max", label: "Max" },
      ],
    },
  ],
  [ProviderDriverKind.make("opencode")]: [
    {
      id: "variant",
      label: "Reasoning",
      type: "select",
      choices: EFFORT_CHOICES,
    },
    {
      id: "agent",
      label: "Agent",
      type: "select",
      choices: [
        { id: "build", label: "Build", isDefault: true },
        { id: "plan", label: "Plan" },
      ],
    },
  ],
};

let nextKey = 0;
function newEditorKey(): string {
  nextKey += 1;
  return `k${nextKey}`;
}

function choiceFromPreset(choice: {
  id: string;
  label: string;
  isDefault?: boolean;
}): EditorChoice {
  return { key: newEditorKey(), id: choice.id, label: choice.label, isDefault: !!choice.isDefault };
}

export function descriptorFromPreset(preset: DescriptorPreset): EditorDescriptor {
  return {
    key: newEditorKey(),
    type: preset.type,
    id: preset.id,
    label: preset.label,
    choices: (preset.choices ?? []).map(choiceFromPreset),
  };
}

export function emptyEditorDescriptor(): EditorDescriptor {
  return { key: newEditorKey(), type: "select", id: "", label: "", choices: [] };
}

export function emptyEditorChoice(): EditorChoice {
  return { key: newEditorKey(), id: "", label: "", isDefault: false };
}

/** Custom entries lack runtime profiles for prompt-injected choices, so do not store them as ordinary
 * options. */
function descriptorToEditor(descriptor: ProviderOptionDescriptor): EditorDescriptor {
  const promptInjected = new Set(
    descriptor.type === "select" ? (descriptor.promptInjectedValues ?? []) : [],
  );
  const choices =
    descriptor.type === "select"
      ? descriptor.options.filter((option) => !promptInjected.has(option.id))
      : [];
  const defaultChoice =
    choices.find((option) => option.id === descriptor.currentValue) ??
    choices.find((option) => option.isDefault);
  return {
    key: newEditorKey(),
    type: descriptor.type,
    ...(descriptor.type === "select" && descriptor.role ? { role: descriptor.role } : {}),
    id: descriptor.id,
    label: descriptor.label,
    ...(descriptor.description !== undefined ? { description: descriptor.description } : {}),
    ...(descriptor.type === "boolean" && descriptor.currentValue !== undefined
      ? { currentBooleanValue: descriptor.currentValue }
      : {}),
    choices: choices.map((option) => ({
      key: newEditorKey(),
      id: option.id,
      label: option.label,
      description: option.description,
      isDefault: option === defaultChoice,
    })),
  };
}

export function draftFromDefinition(entry: CustomModelDefinition): CustomModelDraft {
  return {
    slug: entry.slug,
    name: entry.name === entry.slug ? "" : entry.name,
    descriptors: (entry.capabilities?.optionDescriptors ?? []).map(descriptorToEditor),
  };
}

/** Claude context choices require runtime suffix mappings that custom entries do not carry. */
export function descriptorsFromCapabilities(
  capabilities: ModelCapabilities | null | undefined,
  driverKind: ProviderDriverKind | null,
): EditorDescriptor[] {
  return (capabilities?.optionDescriptors ?? [])
    .filter((descriptor) => driverKind !== "claudeAgent" || descriptor.id !== "contextWindow")
    .map(descriptorToEditor)
    .filter((descriptor) => descriptor.type !== "select" || descriptor.choices.length > 0);
}

export function matchesModelFilter(
  model: Pick<ServerProviderModel, "slug" | "name">,
  needle: string,
) {
  return (
    !needle ||
    model.name.normalize().toLowerCase().includes(needle) ||
    model.slug.normalize().toLowerCase().includes(needle)
  );
}

export function offersFastMode(caps: ModelCapabilities | null) {
  return (
    !!caps?.supportsFastMode ||
    !!caps?.optionDescriptors?.some(
      (option) =>
        option.id === "serviceTier" &&
        option.type === "select" &&
        option.options.some((choice) => choice.id === "fast"),
    )
  );
}

function validateModelId(
  draft: CustomModelDraft,
  existing: ReadonlyArray<ServerProviderModel> = [],
): string | null {
  const slug = draft.slug.trim();
  if (!slug) return "Enter a model ID.";
  if (slug.length > MAX_CUSTOM_MODEL_LENGTH)
    return `Model IDs can be up to ${MAX_CUSTOM_MODEL_LENGTH} characters.`;
  const duplicate = existing.find((model) => model.slug === slug);
  if (duplicate)
    return duplicate.isCustom
      ? "This model is already saved."
      : "This model is built in. Choose it from the list to rename it.";
  return null;
}

export function validateDraft(
  draft: CustomModelDraft,
  existing: ReadonlyArray<ServerProviderModel> = [],
): string | null {
  const invalid = validateModelId(draft, existing);
  if (invalid) return invalid;
  const seenIds = new Set<string>();
  for (const [index, descriptor] of draft.descriptors.entries()) {
    const position = index + 1;
    const id = descriptor.id.trim();
    if (!id) return `Enter an ID for option ${position}.`;
    if (seenIds.has(id)) return `Option ${position} repeats the ID “${id}”.`;
    seenIds.add(id);
    if (!descriptor.label.trim()) return `Enter a label for option ${position}.`;
    if (descriptor.type !== "select") continue;
    if (descriptor.choices.length === 0) return `Add a choice to option ${position}.`;
    const seenChoices = new Set<string>();
    let defaults = 0;
    for (const choice of descriptor.choices) {
      const choiceId = choice.id.trim();
      if (!choiceId) return `Enter a value for each choice in option ${position}.`;
      if (seenChoices.has(choiceId)) return `Option ${position} repeats the choice “${choiceId}”.`;
      if (choice.isDefault && ++defaults > 1) return `Choose one default for option ${position}.`;
      seenChoices.add(choiceId);
    }
  }
  return null;
}

export function definitionFromDraft(draft: CustomModelDraft): CustomModelDefinition {
  const descriptors: ProviderOptionDescriptor[] = draft.descriptors.map((descriptor) => {
    const id = descriptor.id.trim();
    const label = descriptor.label.trim();
    if (descriptor.type === "boolean") {
      return {
        id,
        label,
        type: "boolean",
        ...(descriptor.description !== undefined ? { description: descriptor.description } : {}),
        ...(descriptor.currentBooleanValue !== undefined
          ? { currentValue: descriptor.currentBooleanValue }
          : {}),
      };
    }
    const options = descriptor.choices.map((choice) => ({
      id: choice.id.trim(),
      label: choice.label.trim() || choice.id.trim(),
      ...(choice.description !== undefined ? { description: choice.description } : {}),
      ...(choice.isDefault ? { isDefault: true } : {}),
    }));
    const currentValue = options.find((option) => option.isDefault)?.id;
    return {
      id,
      label,
      type: "select",
      ...(descriptor.description !== undefined ? { description: descriptor.description } : {}),
      options,
      ...(descriptor.role ? { role: descriptor.role } : {}),
      ...(currentValue ? { currentValue } : {}),
    };
  });
  const name = draft.name.trim();
  return {
    slug: draft.slug.trim(),
    name: name || draft.slug.trim(),
    capabilities:
      descriptors.length > 0 ? createModelCapabilities({ optionDescriptors: descriptors }) : null,
  };
}

// Account-managed catalogs cannot accept arbitrary IDs. The runtime remains the
// source of truth for discovery even on drivers that support custom models.
export function canEditAccountModels(
  driver: string,
  config: Readonly<Record<string, unknown>>,
  locked: readonly string[],
  subscriptionSharing = false,
) {
  return (
    !!providerAccountSchema(driver)?.fields.customModels &&
    !["copilot", "antigravity", "droid", "openrouter"].includes(driver) &&
    !subscriptionSharing &&
    !(driver === "codex" && config.setupMode === "managed") &&
    !locked.includes("config.customModels")
  );
}

export function accountModelCatalog(models: readonly ServerProviderModel[], raw: unknown) {
  const settings: readonly CustomModelSetting[] = Array.isArray(raw) ? raw : [];
  const entries = readCustomModelEntries(settings);
  const builtIns = models.filter((model) => !model.isCustom);
  const ids = new Set(builtIns.map((model) => model.slug));
  // Ignore stale runtime echoes after removal. Keep unavailable saved entries editable.
  const custom = entries
    .filter((entry) => !ids.has(entry.slug))
    .map(({ slug, name, capabilities }) => ({ slug, name, capabilities, isCustom: true }));
  const listed: ServerProviderModel[] = [...custom, ...builtIns];
  return { settings, entries, builtIns, listed };
}
export type ModelCatalog = ReturnType<typeof accountModelCatalog>;
export type ModelEdit = {
  readonly draft: CustomModelDraft;
  readonly initial: CustomModelDraft;
  readonly builtIn: boolean;
  readonly remove: boolean;
};

export function startModelEdit(catalog: ModelCatalog, slug = ""): ModelEdit | null {
  const existing = catalog.entries.find((entry) => entry.slug === slug);
  const builtIn = catalog.builtIns.some((model) => model.slug === slug);
  if (slug && !existing && !builtIn) return null;
  const initial = draftFromDefinition({
    slug,
    name: existing?.name ?? slug,
    capabilities: builtIn ? null : (existing?.capabilities ?? null),
  });
  return { draft: initial, initial, builtIn, remove: false };
}

/** Only replace the touched entry. Re-encoding siblings would erase metadata
 * from a different server version or normalize legacy strings on an unrelated edit. */
export function modelChange(
  catalog: ModelCatalog,
  edit: ModelEdit | null,
): {
  error?: string;
  invalidId?: boolean;
  customModels?: readonly CustomModelSetting[];
} {
  if (!edit) return {};
  const { draft, initial, builtIn, remove } = edit;
  const others = initial.slug ? [] : catalog.listed;
  const problem = validateDraft(draft, others);
  if (problem && !remove) return { error: problem, invalidId: !!validateModelId(draft, others) };
  const entry = catalog.entries.find((model) => model.slug === initial.slug);
  const next = definitionFromDraft(draft);
  const resetName = builtIn && next.name === next.slug;
  if (
    !remove &&
    initial.slug &&
    draft.name.trim() === initial.name &&
    draft.descriptors === initial.descriptors
  )
    return {};
  if (!entry && (remove || resetName)) return {};
  const matches = (model: CustomModelSetting) =>
    (typeof model === "string" ? model : model.slug).trim() === initial.slug;
  if (remove || resetName)
    return { customModels: catalog.settings.filter((model) => !matches(model)) };
  const replacement = toCustomModelSetting(
    entry && (builtIn || draft.descriptors === initial.descriptors)
      ? { ...entry, name: next.name }
      : next,
  );
  return {
    customModels: entry
      ? catalog.settings.map((model) => (matches(model) ? replacement : model))
      : [...catalog.settings, replacement],
  };
}

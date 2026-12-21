// Adapted from T3 Code, copyright (c) 2026 T3 Tools Inc. (MIT).
import { ProviderDriverKind, type ServerProviderModel } from "@tabs/contracts";
import { describe, expect, it } from "vitest";

import {
  definitionFromDraft,
  draftFromDefinition,
  type CustomModelDraft,
  descriptorsFromCapabilities,
  descriptorFromPreset,
  validateDraft,
  DESCRIPTOR_PRESETS_BY_KIND,
  accountModelCatalog,
  modelChange,
  startModelEdit,
  canEditAccountModels,
  matchesModelFilter,
  offersFastMode,
} from "./customModelEditor.logic";

const draft = (overrides: Partial<CustomModelDraft>): CustomModelDraft => ({
  slug: "my-model",
  name: "",
  descriptors: [],
  ...overrides,
});

describe("customModelEditor.logic", () => {
  it("round-trips a definition through the draft, marking the current value as default", () => {
    const definition = definitionFromDraft(
      draft({
        name: " My Model ",
        descriptors: [
          {
            key: "a",
            type: "select",
            id: "reasoningEffort",
            label: "Reasoning",
            choices: [
              { key: "a1", id: "low", label: "Low", isDefault: false },
              { key: "a2", id: "high", label: "", isDefault: true },
            ],
          },
          { key: "b", type: "boolean", id: "fastMode", label: "Fast Mode", choices: [] },
        ],
      }),
    );

    expect(definition).toMatchObject({
      slug: "my-model",
      name: "My Model",
      capabilities: {
        optionDescriptors: [
          {
            id: "reasoningEffort",
            label: "Reasoning",
            type: "select",
            options: [
              { id: "low", label: "Low" },
              { id: "high", label: "high", isDefault: true },
            ],
            currentValue: "high",
          },
          { id: "fastMode", label: "Fast Mode", type: "boolean" },
        ],
      },
    });

    const reopened = draftFromDefinition(definition);
    expect(reopened.name).toBe("My Model");
    expect(reopened.descriptors.map((descriptor) => descriptor.id)).toEqual([
      "reasoningEffort",
      "fastMode",
    ]);
    expect(reopened.descriptors[0]!.choices.map((choice) => choice.isDefault)).toEqual([
      false,
      true,
    ]);
  });
});

const driver = ProviderDriverKind.make("codex");
const builtIn: ServerProviderModel = {
  slug: "gpt-5",
  name: "GPT-5",
  capabilities: null,
  isCustom: false,
};
const stored = ["studio", { slug: "preview", name: "Preview" }];
const catalog = accountModelCatalog(
  [builtIn, { ...builtIn, isCustom: true, slug: "gone" }],
  stored,
);

it("validates trimmed identifiers and keeps opaque aliases and Unicode names", () => {
  expect(validateDraft(draft({ slug: " " }))).toMatch(/ID/);
  expect(validateDraft(draft({ slug: "a".repeat(257) }))).toMatch(/256/);
  expect(validateDraft(draft({ slug: " gpt-5 " }), catalog.listed)).toMatch(/built in/);
  expect(validateDraft(draft({ slug: " preview " }), catalog.listed)).toMatch(/saved/);
  expect(definitionFromDraft(draft({ slug: "  Mini  ", name: "  تجربة " }))).toMatchObject({
    slug: "Mini",
    name: "تجربة",
  });
  expect(validateDraft(draft({ slug: "GPT-5" }), catalog.listed)).toBeNull();
});

it("copies available defaults and metadata without prompt-only or Claude profile choices", () => {
  const copied = descriptorsFromCapabilities(
    {
      optionDescriptors: [
        {
          id: "thought",
          role: "reasoning",
          label: "Effort",
          type: "select",
          description: "Pick",
          options: [
            { id: "low", label: "Low", description: "Short", isDefault: true },
            { id: "high", label: "High" },
            { id: "magic", label: "Magic" },
          ],
          currentValue: "high",
          promptInjectedValues: ["magic"],
        },
        {
          id: "contextWindow",
          label: "Window",
          type: "select",
          options: [{ id: "1m", label: "Long" }],
        },
        {
          id: "special",
          label: "Magic",
          type: "select",
          options: [{ id: "always", label: "Always" }],
          promptInjectedValues: ["always"],
        },
        { id: "thinking", label: "Thinking", type: "boolean", currentValue: false },
      ],
    },
    ProviderDriverKind.make("claudeAgent"),
  );
  expect(copied).toHaveLength(2);
  const descriptors = definitionFromDraft(draft({ descriptors: copied })).capabilities
    ?.optionDescriptors;
  expect(descriptors).toEqual([
    {
      id: "thought",
      role: "reasoning",
      label: "Effort",
      type: "select",
      description: "Pick",
      currentValue: "high",
      options: [
        { id: "low", label: "Low", description: "Short" },
        { id: "high", label: "High", isDefault: true },
      ],
    },
    { id: "thinking", label: "Thinking", type: "boolean", currentValue: false },
  ]);
});

it("checks presets, repeated IDs, duplicate choices and conflicting defaults", () => {
  const preset = DESCRIPTOR_PRESETS_BY_KIND[driver]![0]!;
  const first = descriptorFromPreset(preset);
  const second = descriptorFromPreset(preset);
  expect(first.key).not.toBe(second.key);
  expect(first.choices[0]?.key).not.toBe(second.choices[0]?.key);
  expect(validateDraft(draft({ descriptors: [first] }))).toBeNull();
  expect(validateDraft(draft({ descriptors: [first, { ...second, id: " " + first.id }] }))).toMatch(
    /repeats/,
  );
  for (const change of [
    { id: " " },
    { label: " " },
    { choices: [] },
    { choices: [{ ...first.choices[0]!, id: "" }] },
    { choices: [...first.choices, first.choices[0]!] },
    { choices: first.choices.map((choice) => ({ ...choice, isDefault: true })) },
  ]) {
    expect(validateDraft(draft({ descriptors: [{ ...first, ...change }] }))).toBeTruthy();
  }
});

it("keeps stored order and untouched siblings and ignores removed runtime rows", () => {
  expect(catalog.listed.map((entry) => entry.slug)).toEqual(["studio", "preview", "gpt-5"]);
  expect(startModelEdit(catalog, "gone")).toBeNull();
  const edit = startModelEdit(catalog, "studio")!;
  expect(modelChange(catalog, edit)).toEqual({});
  const next = modelChange(catalog, { ...edit, draft: { ...edit.draft, name: "Studio" } });
  expect(next.customModels).toEqual([{ slug: "studio", name: "Studio" }, stored[1]]);
  expect(next.customModels?.[1]).toBe(stored[1]);
  expect(modelChange(catalog, { ...edit, remove: true })).toEqual({ customModels: [stored[1]] });
  const builtin = startModelEdit(catalog, "gpt-5")!;
  expect(builtin.builtIn).toBe(true);
  const renamed = modelChange(catalog, { ...builtin, draft: { ...builtin.draft, name: "North" } });
  expect(renamed.customModels?.at(-1)).toEqual({ slug: "gpt-5", name: "North" });
  const reopened = accountModelCatalog([builtIn], renamed.customModels);
  const reset = startModelEdit(reopened, "gpt-5")!;
  expect(modelChange(reopened, { ...reset, draft: { ...reset.draft, name: "" } })).toEqual({
    customModels: stored,
  });
});

it("respects policy and provider-managed catalogs", () => {
  for (const kind of ["copilot", "antigravity", "openrouter", "droid", "unknown"])
    expect(canEditAccountModels(kind, {}, [])).toBe(false);
  expect(canEditAccountModels("codex", { setupMode: "managed" }, [])).toBe(false);
  expect(canEditAccountModels("codex", {}, [], true)).toBe(false);
  expect(canEditAccountModels("codex", {}, ["config.customModels"])).toBe(false);
  for (const kind of ["codex", "acpRegistry", "claudeAgent", "pi", "kilo", "muse"])
    expect(canEditAccountModels(kind, {}, [])).toBe(true);
});
it("matches normalized labels and uses the service tier ID in any language", () => {
  expect(matchesModelFilter({ slug: "home", name: "E\u0301toile" }, "étoile")).toBe(true);
  expect(matchesModelFilter({ slug: "Café", name: "Bistro" }, "café")).toBe(true);
  expect(
    offersFastMode({
      optionDescriptors: [
        {
          type: "select",
          id: "serviceTier",
          label: "Vitesse",
          options: [{ id: "fast", label: "Rapide" }],
        },
      ],
    }),
  ).toBe(true);
  expect(offersFastMode(null)).toBe(false);
});

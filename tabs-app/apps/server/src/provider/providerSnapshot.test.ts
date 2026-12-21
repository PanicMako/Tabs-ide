import { describe, expect, it } from "vitest";
import { ProviderDriverKind, type ModelCapabilities } from "@tabs/contracts";
import { createModelCapabilities } from "@tabs/shared/model";

import { normalizeProviderAuth, providerModelsFromSettings } from "./providerSnapshot";

describe("normalizeProviderAuth", () => {
  it("classifies metered and account credentials through the shared contract", () => {
    expect(
      normalizeProviderAuth({
        status: "authenticated",
        type: "apiKey",
        label: "Provider API Key (usage-based)",
      }),
    ).toMatchObject({
      credentialSource: "api_key",
      billingLabel: "Provider API Key (usage-based)",
    });
    expect(normalizeProviderAuth({ status: "authenticated", type: "oauth" })).toMatchObject({
      credentialSource: "account",
    });
  });
});

const OPENCODE_CUSTOM_MODEL_CAPABILITIES: ModelCapabilities = createModelCapabilities({
  optionDescriptors: [
    {
      id: "variant",
      label: "Reasoning",
      type: "select",
      options: [{ id: "medium", label: "Medium", isDefault: true }],
      currentValue: "medium",
    },
    {
      id: "agent",
      label: "Agent",
      type: "select",
      options: [{ id: "build", label: "Build", isDefault: true }],
      currentValue: "build",
    },
  ],
});

describe("providerModelsFromSettings", () => {
  it("applies the provided capabilities to custom models", () => {
    const models = providerModelsFromSettings(
      [],
      "opencode" as ProviderDriverKind,
      ["openai/gpt-5"],
      OPENCODE_CUSTOM_MODEL_CAPABILITIES,
    );

    expect(models).toEqual([
      {
        slug: "openai/gpt-5",
        name: "openai/gpt-5",
        isCustom: true,
        capabilities: OPENCODE_CUSTOM_MODEL_CAPABILITIES,
      },
    ]);
  });
});

it("classifies Cursor and Antigravity API-key auth without claiming an account login", () => {
  for (const type of ["api-key", "gemini-api-key"]) {
    expect(normalizeProviderAuth({ status: "unknown", type })).toEqual({
      status: "unknown",
      type,
      credentialSource: "api_key",
    });
  }
});

describe("account model names", () => {
  const builtin = {
    slug: "gpt-5.4",
    name: "GPT-5.4",
    shortName: "5.4",
    aliases: ["5.4"],
    isDefault: true,
    isCustom: false,
    capabilities: OPENCODE_CUSTOM_MODEL_CAPABILITIES,
  };
  it("changes the displayed label without changing the dispatch ID or runtime options", () => {
    const renamed = providerModelsFromSettings(
      [builtin],
      [
        {
          slug: "gpt-5.4",
          name: "Team model",
          capabilities: { optionDescriptors: [] },
        },
      ],
      null,
    );
    const { shortName: _short, ...original } = builtin;
    expect(renamed).toEqual([{ ...original, name: "Team model" }]);
    expect(providerModelsFromSettings([builtin], ["gpt-5.4"], null)[0]).toBe(builtin);
  });
  it("preserves an exact alias collision and uses the first saved definition in either overload", () => {
    const entries = [
      { slug: " 5.4 ", name: "Legacy", capabilities: OPENCODE_CUSTOM_MODEL_CAPABILITIES },
      "5.4",
      "r/a",
    ];
    const result = providerModelsFromSettings([builtin], entries, null);
    expect(result).toEqual(
      providerModelsFromSettings([builtin], ProviderDriverKind.make("codex"), entries, null),
    );
    expect(result.map((model) => model.slug)).toEqual(["gpt-5.4", "5.4", "r/a"]);
    expect(result[1]).toMatchObject({
      name: "Legacy",
      isCustom: true,
      capabilities: { optionDescriptors: OPENCODE_CUSTOM_MODEL_CAPABILITIES.optionDescriptors },
    });
    expect(result[2]?.capabilities).toBeNull();
  });
});

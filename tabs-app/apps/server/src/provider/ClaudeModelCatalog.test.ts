// Model discovery and routing adapted from T3 Code, copyright (c) 2026 T3 Tools Inc. (MIT).
import { assert, describe, expect, it } from "@effect/vitest";
import { ProviderInstanceId } from "@tabs/contracts";

import { hasValidClaudeManifestAdapters } from "./ClaudeModelManifest.ts";
import type { ModelManifestData } from "./ModelManifest.ts";
import {
  BUNDLED_CLAUDE_MODEL_CATALOG,
  claudeReportedModels,
  withClaudeCodeModelRoutes,
  resolveClaudeReportedModelSlug,
  formatClaudeVersionUpgradeMessage,
  normalizeClaudeCatalogEffort,
  resolveClaudeCatalogApiModelId,
  resolveClaudeCatalogContextWindowTokens,
  resolveClaudeCatalogEffort,
  resolveClaudeModelCatalog,
  resolveClaudeModelsForVersion,
  resolveClaudeModelSlug,
  resolveClaudeUpdateRequiredModels,
  scopeClaudeModelCatalog,
} from "./ClaudeModelCatalog.ts";

/**
 * Test policy: adding or changing a real Claude model in model-manifest.json
 * must not add or update tests here. These synthetic fixtures cover resolver
 * behavior once. Add a test only when Claude adapter semantics change, such
 * as introducing a new compatibility rule or dispatch mapping type.
 */

const manifest = (): ModelManifestData => ({
  version: 1,
  currentModels: {},
  providers: {
    claudeAgent: {
      profiles: {
        synthetic: {
          capabilities: {
            optionDescriptors: [
              {
                id: "effort",
                label: "Reasoning",
                type: "select",
                options: [{ id: "extreme", label: "Extreme", isDefault: true }],
              },
              {
                id: "contextWindow",
                label: "Context Window",
                type: "select",
                options: [
                  { id: "large", label: "Large", isDefault: true },
                  { id: "small", label: "Small" },
                ],
              },
            ],
          },
          adapter: {
            claudeCode: {
              effortMap: { extreme: "high" },
              modelSuffixes: { contextWindow: { large: "[large]" } },
            },
          },
        },
      },
      models: [
        {
          slug: "claude-synthetic-next",
          name: "Claude Synthetic Next",
          aliases: ["synthetic"],
          status: "current",
          profile: "synthetic",
          adapter: { claudeCode: { minVersion: "3.2.0" } },
        },
      ],
    },
  },
});

describe("Claude model catalog", () => {
  it("resolves capacity from selected options and fixed catalog windows without guessing custom models", () => {
    const source = manifest();
    const profile = source.providers!.claudeAgent!.profiles.synthetic!;
    const catalog = resolveClaudeModelCatalog({
      ...source,
      providers: {
        claudeAgent: {
          ...source.providers!.claudeAgent!,
          profiles: {
            fixed: {
              capabilities: { optionDescriptors: [] },
              adapter: { claudeCode: { fixedContextWindowTokens: 64_000 } },
            },
            synthetic: {
              ...profile,
              adapter: { claudeCode: { contextWindowTokens: { large: 1_000_000, small: 32_000 } } },
            },
          },
          models: [
            ...source.providers!.claudeAgent!.models,
            {
              slug: "fixed",
              name: "Fixed",
              status: "current",
              profile: "fixed",
            },
          ],
        },
      },
    });
    const selection = { instanceId: ProviderInstanceId.make("claudeAgent"), model: "synthetic" };
    assert.equal(resolveClaudeCatalogContextWindowTokens(catalog, selection), 1_000_000);
    assert.equal(
      resolveClaudeCatalogContextWindowTokens(catalog, {
        ...selection,
        options: [{ id: "contextWindow", value: "small" }],
      }),
      32_000,
    );
    assert.equal(
      resolveClaudeCatalogContextWindowTokens(catalog, { ...selection, model: "fixed" }),
      64_000,
    );
    assert.isUndefined(
      resolveClaudeCatalogContextWindowTokens(catalog, { ...selection, model: "custom" }),
    );
  });

  it("filters models at runtime-version boundaries and derives the upgrade message", () => {
    const catalog = resolveClaudeModelCatalog(manifest());
    assert.deepStrictEqual(resolveClaudeModelsForVersion(catalog, "3.1.9"), []);
    assert.deepStrictEqual(
      resolveClaudeModelsForVersion(catalog, "3.2.0").map((model) => model.slug),
      ["claude-synthetic-next"],
    );
    assert.strictEqual(
      formatClaudeVersionUpgradeMessage(catalog, "3.1.9"),
      "Claude Code v3.1.9 is too old for Claude Synthetic Next. Upgrade to v3.2.0 or newer to access it.",
    );
  });

  it("resolves aliases and declarative adapter mappings", () => {
    const base = manifest();
    const input: ModelManifestData = {
      ...base,
      providers: {
        ...base.providers,
        claudeAgent: {
          ...base.providers!.claudeAgent!,
          models: [
            {
              slug: "claude-synthetic-collision",
              name: "Claude Synthetic Collision",
              aliases: ["claude-synthetic-next"],
              status: "current",
            },
            ...base.providers!.claudeAgent!.models,
          ],
        },
      },
    };
    const catalog = resolveClaudeModelCatalog(input);
    assert.strictEqual(resolveClaudeModelSlug(catalog, "synthetic"), "claude-synthetic-next");
    assert.strictEqual(
      resolveClaudeModelSlug(catalog, "claude-synthetic-next"),
      "claude-synthetic-next",
    );
    assert.strictEqual(normalizeClaudeCatalogEffort(catalog, "extreme", "synthetic"), "high");
    assert.strictEqual(
      resolveClaudeCatalogApiModelId(catalog, {
        instanceId: ProviderInstanceId.make("claudeAgent"),
        model: "synthetic",
      }),
      "claude-synthetic-next[large]",
    );
  });

  it("rejects malformed adapter mappings", () => {
    const base = manifest();
    const malformed: ModelManifestData = {
      ...base,
      providers: {
        ...base.providers,
        claudeAgent: {
          ...base.providers!.claudeAgent!,
          profiles: {
            ...base.providers!.claudeAgent!.profiles,
            synthetic: {
              ...base.providers!.claudeAgent!.profiles.synthetic!,
              adapter: { claudeCode: { effortMap: { extreme: 123 } } },
            },
          },
        },
      },
    };
    assert.isFalse(hasValidClaudeManifestAdapters(malformed));
  });

  it("counts a configured gateway alias as reported even when it resolves to a catalog model", () => {
    const catalog = resolveClaudeModelCatalog(manifest());
    const reported = [
      {
        value: "gateway/current[1m]",
        resolvedModel: "claude-synthetic-next",
        displayName: "Current",
        description: "",
      },
    ];

    assert.deepStrictEqual(claudeReportedModels(catalog, ["GATEWAY/current"], reported), {
      models: [],
      hasNonCatalogModels: true,
    });
    assert.deepStrictEqual(claudeReportedModels(catalog, [], reported), {
      models: [],
      hasNonCatalogModels: false,
    });
  });

  it("lists a modelPicker model that the family aliases resolve to", () => {
    // Claude Code 2.1.337 folds the picker row into opus/sonnet/haiku when ANTHROPIC_DEFAULT_*_MODEL names it.
    const reported = [
      { value: "default", resolvedModel: "codex-2/gpt-6.1-sol[1m]", displayName: "Default" },
      { value: "opus", resolvedModel: "codex-2/gpt-6.1-sol", displayName: "codex-2/gpt-6.1-sol" },
      { value: "sonnet", resolvedModel: "codex-2/gpt-6.1-sol", displayName: "codex-2/gpt-6.1-sol" },
      { value: "haiku", resolvedModel: "codex-2/gpt-6.1-sol", displayName: "codex-2/gpt-6.1-sol" },
      {
        value: "codex-2/gpt-6-astra",
        resolvedModel: "codex-2/gpt-6-astra",
        displayName: "codex-2/gpt-6-astra",
      },
    ].map((model) => ({ ...model, description: "" }));

    const slugs = claudeReportedModels(BUNDLED_CLAUDE_MODEL_CATALOG, [], reported).models.map(
      (model) => model.slug,
    );

    assert.include(slugs, "codex-2/gpt-6-astra");
    assert.include(slugs, "codex-2/gpt-6.1-sol");
  });

  it("keeps the modelPicker label of a model the family aliases resolve to", () => {
    // Claude Code 2.1.352 lists the alias rows first, then the labeled modelPicker row for the same id.
    const reported = [
      { value: "default", resolvedModel: "acme/route[1m]", displayName: "Default (recommended)" },
      { value: "opus", resolvedModel: "acme/route[1m]", displayName: "acme/route[1m]" },
      { value: "sonnet", resolvedModel: "acme/route[1m]", displayName: "acme/route[1m]" },
      { value: "haiku", resolvedModel: "acme/route[1m]", displayName: "acme/route[1m]" },
      { value: "acme/route[1m]", resolvedModel: "acme/route[1m]", displayName: "route · gateway" },
    ].map((model) => ({ ...model, description: "" }));

    const route = claudeReportedModels(BUNDLED_CLAUDE_MODEL_CATALOG, [], reported).models.find(
      (model) => model.slug.startsWith("acme/route"),
    );

    assert.strictEqual(route?.name, "route · gateway");
  });

  it.each([
    ["synthetic", "gateway/current", ["synthetic"], true],
    ["synthetic", "gateway/current", [], false],
    ["sonnet", "gateway/current", ["sonnet"], false],
  ])(
    "checks gateway inventory for %s resolving to %s with custom models %j",
    (value, resolvedModel, customModels, hasNonCatalogModels) => {
      const catalog =
        value === "sonnet" ? BUNDLED_CLAUDE_MODEL_CATALOG : resolveClaudeModelCatalog(manifest());
      const reported = [{ value, resolvedModel, displayName: "", description: "" }];

      assert.strictEqual(
        claudeReportedModels(catalog, customModels, reported).hasNonCatalogModels,
        hasNonCatalogModels,
      );
    },
  );

  it("keeps catalog identities while routing Bedrock and Vertex and applying context once", () => {
    const catalog = resolveClaudeModelCatalog(manifest());
    const selection = { instanceId: ProviderInstanceId.make("claudeAgent"), model: "synthetic" };
    const resolved = "claude-synthetic-next";
    const routed = withClaudeCodeModelRoutes(catalog, [
      { value: "default", resolvedModel: "global.anthropic." + resolved },
      { value: "sonnet[1m]", resolvedModel: "us.anthropic." + resolved + "-v1:0" },
      { value: "opus", resolvedModel: resolved + "@20260102" },
    ]);
    assert.equal(resolveClaudeCatalogApiModelId(routed, selection), "sonnet[large]");
    assert.equal(
      resolveClaudeCatalogApiModelId(
        withClaudeCodeModelRoutes(catalog, [
          { value: "opus", resolvedModel: resolved + "@20260102" },
        ]),
        selection,
      ),
      "opus[large]",
    );
    assert.equal(resolveClaudeReportedModelSlug(catalog, resolved + "-20260102"), resolved);
    assert.equal(resolveClaudeReportedModelSlug(catalog, "custom-20260102"), "custom-20260102");
    assert.equal(
      resolveClaudeCatalogApiModelId(scopeClaudeModelCatalog(routed, ["synthetic"]), selection),
      "synthetic",
    );
    assert.strictEqual(
      withClaudeCodeModelRoutes(catalog, [{ value: "sonnet", resolvedModel: resolved }]),
      catalog,
    );
  });

  it("preserves opaque gateway parameters and only forwards known effort levels", () => {
    const catalog = resolveClaudeModelCatalog(manifest());
    const result = claudeReportedModels(
      catalog,
      [],
      ["acme/a[fast]", "acme/a[slow]"].map((value) => ({
        value,
        displayName: value,
        description: "",
        supportsEffort: true,
        supportedEffortLevels: ["high", "low"],
      })),
    );
    assert.deepEqual(
      result.models.map((model) => model.slug),
      ["acme/a[fast]", "acme/a[slow]"],
    );
    assert.equal(resolveClaudeCatalogEffort(catalog, "acme/a", "default"), undefined);
    assert.equal(resolveClaudeCatalogEffort(catalog, "acme/a", "high"), "high");
    assert.equal(resolveClaudeCatalogEffort(catalog, "acme/a", "bogus"), undefined);
  });

  it("appends custom models with their own descriptors and keeps bare slugs opaque", () => {
    const catalog = scopeClaudeModelCatalog(resolveClaudeModelCatalog(manifest()), [
      "synthetic",
      {
        slug: "claude-custom-tuned",
        name: "Tuned",
        capabilities: {
          optionDescriptors: [
            {
              id: "effort",
              label: "Reasoning",
              type: "select",
              options: [
                { id: "gentle", label: "Gentle", isDefault: true },
                { id: "brutal", label: "Brutal" },
              ],
            },
          ],
        },
      },
    ]);

    // The bare custom slug shadows the built-in alias, so it no longer resolves to it.
    assert.strictEqual(resolveClaudeModelSlug(catalog, "synthetic"), "synthetic");
    assert.strictEqual(resolveClaudeCatalogEffort(catalog, "synthetic", "extreme"), undefined);

    // The entry with descriptors resolves user-defined effort ids and passes
    // them through untouched (no effortMap, no model suffix).
    assert.strictEqual(
      resolveClaudeCatalogEffort(catalog, "claude-custom-tuned", "brutal"),
      "brutal",
    );
    assert.strictEqual(
      resolveClaudeCatalogEffort(catalog, "claude-custom-tuned", "bogus"),
      "gentle",
    );
    assert.strictEqual(
      normalizeClaudeCatalogEffort(catalog, "brutal", "claude-custom-tuned"),
      "brutal",
    );
    assert.strictEqual(
      resolveClaudeCatalogApiModelId(catalog, {
        instanceId: ProviderInstanceId.make("claudeAgent"),
        model: "claude-custom-tuned",
        options: [{ id: "effort", value: "brutal" }],
      }),
      "claude-custom-tuned",
    );
    assert.deepStrictEqual(
      resolveClaudeModelsForVersion(catalog, "3.2.0").map((model) => model.slug),
      ["claude-synthetic-next", "claude-custom-tuned"],
    );
  });
});

describe("resolveClaudeUpdateRequiredModels", () => {
  const entry = (slug: string, minVersion: string | undefined, isLegacy = false) =>
    ({
      model: { slug, name: slug, isCustom: false, isLegacy, capabilities: null },
      compatibility: minVersion === undefined ? {} : { minVersion },
    }) as never;
  const catalog = {
    models: [
      entry("new-model", "2.5.0"),
      entry("old-model", "1.0.0"),
      entry("legacy", "9.0.0", true),
    ],
  } as never;

  it("lists current models the installed Claude Code is too old for", () => {
    expect(resolveClaudeUpdateRequiredModels(catalog, "2.0.0")).toEqual([
      { slug: "new-model", name: "new-model", minVersion: "2.5.0" },
    ]);
  });

  it("lists nothing once the version is high enough or unknown", () => {
    expect(resolveClaudeUpdateRequiredModels(catalog, "2.5.0")).toEqual([]);
    expect(resolveClaudeUpdateRequiredModels(catalog, null)).toEqual([]);
  });
});

import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@tabs/contracts";
import { describe, expect, it } from "vitest";

import {
  buildComposerModelChipLabels,
  collectComposerModelMentions,
  deriveMentionableModelOptions,
  formatComposerModelChipLabel,
  formatComposerModelMention,
  rankComposerModelMentions,
} from "./composerModelMentions";

const models = [
  {
    id: "codex:gpt-5.4",
    name: "GPT-5.4",
    slug: "gpt-5.4",
    instanceId: "codex",
    provider: "codex",
    providerLabel: "Codex",
  },
  {
    id: "codex_work:gpt-5.4",
    name: "GPT-5.4",
    slug: "gpt-5.4",
    instanceId: "codex_work",
    provider: "codex",
    providerLabel: "Codex Work",
  },
  {
    id: "opencode:gpt-5.4",
    name: "GPT-5.4",
    slug: "openai/gpt-5.4",
    instanceId: "opencode",
    provider: "opencode",
    providerLabel: "OpenCode",
  },
  {
    id: "claudeAgent:claude-opus-4-1",
    name: "Claude Opus 4.1",
    slug: "claude-opus-4-1",
    instanceId: "claudeAgent",
    provider: "claudeAgent",
    providerLabel: "Claude",
  },
  {
    id: "opencode:opus",
    name: "Claude Opus 4.1",
    slug: "anthropic/claude-opus-4-1",
    instanceId: "opencode",
    provider: "opencode",
    providerLabel: "OpenCode",
  },
];

function rank(query: string): string[] {
  return rankComposerModelMentions(models, query, (model) => model).map((model) => model.id);
}

describe("rankComposerModelMentions", () => {
  it.each(["", "-", "---", ":/-/:"])("offers no models for bare or separator-only @%s", (query) => {
    expect(rank(query)).toEqual([]);
  });

  it("requires at least two characters before matching models", () => {
    expect(rank("g")).toEqual([]);
    expect(rank("c")).toEqual([]);
  });

  it("finds a model across every configured instance that serves it", () => {
    expect(rank("gpt").toSorted()).toEqual([
      "codex:gpt-5.4",
      "codex_work:gpt-5.4",
      "opencode:gpt-5.4",
    ]);
  });

  it("matches extra instances by display name and instance id", () => {
    expect(rank("work:gpt")).toEqual(["codex_work:gpt-5.4"]);
    expect(rank("codex_work:gpt")).toEqual(["codex_work:gpt-5.4"]);
  });

  it("splits words joined with :, / or -", () => {
    expect(rank("opencode:opus")).toEqual(["opencode:opus"]);
    expect(rank("opencode/gpt")).toEqual(["opencode:gpt-5.4"]);
    expect(rank("opencode-opus")).toEqual(["opencode:opus"]);
  });

  it("keeps hyphenated model names whole when they match", () => {
    expect(rank("gpt-5.4").toSorted()).toEqual([
      "codex:gpt-5.4",
      "codex_work:gpt-5.4",
      "opencode:gpt-5.4",
    ]);
  });

  it.each(["src", "pus", "dex"])(
    "does not match arbitrary mid-word substrings for @%s",
    (query) => {
      expect(rank(query)).toEqual([]);
    },
  );
});

describe("deriveMentionableModelOptions and buildComposerModelChipLabels", () => {
  const baseProvider = {
    installed: true,
    version: "1.0.0",
    status: "ready" as const,
    auth: { status: "authenticated" as const },
    checkedAt: "2026-01-01T00:00:00.000Z",
    slashCommands: [],
    skills: [],
  };
  const providers: ReadonlyArray<ServerProvider> = [
    {
      ...baseProvider,
      instanceId: ProviderInstanceId.make("codex"),
      driver: ProviderDriverKind.make("codex"),
      displayName: "Codex",
      enabled: true,
      models: [{ slug: "gpt-5.4", name: "GPT-5.4", isCustom: false, capabilities: null }],
    },
    {
      ...baseProvider,
      instanceId: ProviderInstanceId.make("codex_work"),
      driver: ProviderDriverKind.make("codex"),
      displayName: "Codex Work",
      enabled: true,
      models: [{ slug: "gpt-5.4", name: "GPT-5.4", isCustom: false, capabilities: null }],
    },
    {
      ...baseProvider,
      instanceId: ProviderInstanceId.make("claudeAgent"),
      driver: ProviderDriverKind.make("claudeAgent"),
      displayName: "Claude",
      enabled: true,
      models: [
        { slug: "claude-opus-4-1", name: "Claude Opus 4.1", isCustom: false, capabilities: null },
      ],
    },
    {
      ...baseProvider,
      instanceId: ProviderInstanceId.make("codex_disabled"),
      driver: ProviderDriverKind.make("codex"),
      displayName: "Disabled Codex",
      enabled: false,
      models: [{ slug: "gpt-5.4", name: "GPT-5.4", isCustom: false, capabilities: null }],
    },
  ];

  it("includes enabled supported configured instances and disambiguates duplicate model chips", () => {
    const supported = new Set<ProviderDriverKind>([
      ProviderDriverKind.make("codex"),
      ProviderDriverKind.make("claudeAgent"),
    ]);
    const options = deriveMentionableModelOptions(providers, supported);
    expect(options.map((option) => `${option.instanceId}/${option.slug}`)).toEqual([
      "codex/gpt-5.4",
      "codex_work/gpt-5.4",
      "claudeAgent/claude-opus-4-1",
    ]);

    const labels = buildComposerModelChipLabels(options);
    expect(formatComposerModelChipLabel("codex", "gpt-5.4", labels)).toBe("GPT-5.4 · Codex");
    expect(formatComposerModelChipLabel("codex_work", "gpt-5.4", labels)).toBe(
      "GPT-5.4 · Codex Work",
    );
    expect(formatComposerModelChipLabel("claudeAgent", "claude-opus-4-1", labels)).toBe(
      "Claude Opus 4.1",
    );
  });
});

describe("collectComposerModelMentions", () => {
  it("reads back what formatComposerModelMention writes inside prose", () => {
    const text = `use ${formatComposerModelMention("opencode", "anthropic/opus")}, then model:codex_work/gpt-5.4.`;
    expect(collectComposerModelMentions(text)).toEqual([
      {
        instanceId: "opencode",
        model: "anthropic/opus",
        source: "model:opencode/anthropic/opus",
        start: 4,
        end: 33,
      },
      {
        instanceId: "codex_work",
        model: "gpt-5.4",
        source: "model:codex_work/gpt-5.4",
        start: 40,
        end: 64,
      },
    ]);
  });

  it("bounds mentions at punctuation, quotes, and unmatched brackets", () => {
    expect(
      collectComposerModelMentions('(model:codex/gpt-6.1), "model:opencode/foo(bar)".').map(
        ({ instanceId, model }) => `${instanceId}/${model}`,
      ),
    ).toEqual(["codex/gpt-6.1", "opencode/foo(bar)"]);
  });

  it("ignores malformed or embedded model prefixes", () => {
    for (const text of ["remodel:codex/gpt", "model:codex", "model:/gpt", "model:codex/."]) {
      expect(collectComposerModelMentions(text)).toEqual([]);
    }
  });
});

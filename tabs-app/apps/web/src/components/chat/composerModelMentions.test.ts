import { describe, expect, it } from "vitest";

import {
  collectComposerModelMentions,
  formatComposerModelMention,
  rankComposerModelMentions,
} from "./composerModelMentions";

const models = [
  {
    id: "codex:gpt-5.4",
    name: "GPT-5.4",
    slug: "gpt-5.4",
    provider: "codex",
    providerLabel: "Codex",
  },
  {
    id: "opencode:gpt-5.4",
    name: "GPT-5.4",
    slug: "openai/gpt-5.4",
    provider: "opencode",
    providerLabel: "OpenCode",
  },
  {
    id: "claudeAgent:claude-opus-4-1",
    name: "Claude Opus 4.1",
    slug: "claude-opus-4-1",
    provider: "claudeAgent",
    providerLabel: "Claude",
  },
  {
    id: "opencode:opus",
    name: "Claude Opus 4.1",
    slug: "anthropic/claude-opus-4-1",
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

  it("finds a model across every provider that serves it", () => {
    expect(rank("gpt").toSorted()).toEqual(["codex:gpt-5.4", "opencode:gpt-5.4"]);
  });

  it("splits words joined with :, / or -", () => {
    expect(rank("opencode:opus")).toEqual(["opencode:opus"]);
    expect(rank("opencode/gpt")).toEqual(["opencode:gpt-5.4"]);
    expect(rank("opencode-opus")).toEqual(["opencode:opus"]);
  });

  it("keeps hyphenated model names whole when they match", () => {
    expect(rank("gpt-5.4").toSorted()).toEqual(["codex:gpt-5.4", "opencode:gpt-5.4"]);
  });

  it.each(["src", "pus", "dex"])(
    "does not match arbitrary mid-word substrings for @%s",
    (query) => {
      expect(rank(query)).toEqual([]);
    },
  );
});

describe("collectComposerModelMentions", () => {
  it("reads back what formatComposerModelMention writes inside prose", () => {
    const text = `use ${formatComposerModelMention("opencode", "anthropic/opus")}, then model:codex/gpt-5.4.`;
    expect(collectComposerModelMentions(text)).toEqual([
      {
        provider: "opencode",
        model: "anthropic/opus",
        source: "model:opencode/anthropic/opus",
        start: 4,
        end: 33,
      },
      {
        provider: "codex",
        model: "gpt-5.4",
        source: "model:codex/gpt-5.4",
        start: 40,
        end: 59,
      },
    ]);
  });

  it("ignores malformed or embedded model prefixes", () => {
    for (const text of ["remodel:codex/gpt", "model:codex", "model:/gpt", "model:codex/."]) {
      expect(collectComposerModelMentions(text)).toEqual([]);
    }
  });
});

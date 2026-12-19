import { describe, expect, it } from "vitest";
import {
  buildNewThreadLink,
  parseNewThreadLink,
  parseThreadLinkPrompt,
  PROMPT_LINK_MAX_PROMPT_LENGTH,
  promptLinkDeepLink,
  readPromptLinkTarget,
  revealHiddenCharacters,
} from "./promptLinks";

const promptSearch = (prompt: string) => new URLSearchParams({ prompt }).toString();

describe("prompt links", () => {
  it("marks hidden controls for review without normalizing selected text or breaking emoji", () => {
    const visible = "  مرحبا · 👩🏽‍💻 · 👨‍👩‍👧‍👦 · 漢字\r\nGo\t";
    expect(revealHiddenCharacters(visible)).toBe(visible);
    expect(revealHiddenCharacters("a\u202Etxt\u202C\u200b\u200D\u{E0061}")).toBe(
      "a⟦U+202E⟧txt⟦U+202C⟧⟦U+200B⟧⟦U+200D⟧⟦U+E0061⟧",
    );
  });

  it("round-trips a draft and context without putting them in the landing request", () => {
    const link = buildNewThreadLink({
      prompt: "Fix 2 + 2 & check #42.\nTest again.",
      repository: { owner: "ow-ner", name: "repo" },
      provider: "Codex",
      model: "gpt-5.5",
    });
    const url = new URL(link);
    expect(url.origin + url.pathname + url.search).toBe("https://buildwithtabs.com/new");
    const target = readPromptLinkTarget(link)!;
    expect(target.kind).toBe("new");
    const native = readPromptLinkTarget(promptLinkDeepLink(target))!;
    expect(parseNewThreadLink(native.search)).toEqual({
      ok: true,
      value: {
        kind: "new",
        prompt: { text: "Fix 2 + 2 & check #42.\nTest again.", hiddenCharacters: 0 },
        repository: { owner: "ow-ner", name: "repo" },
        provider: "codex",
        model: "gpt-5.5",
      },
    });
  });

  it("supports reference links and binds prompts to their scoped thread", () => {
    expect(readPromptLinkTarget("https://app.t3.codes/new?prompt=hi")).toEqual({
      kind: "new",
      search: "?prompt=hi",
    });
    expect(readPromptLinkTarget("https://app.t3.codes/threads/owner/thread%2B1?prompt=hi")).toEqual(
      {
        kind: "thread",
        environmentId: "owner",
        threadId: "thread+1",
        search: "?prompt=hi",
      },
    );
    expect(readPromptLinkTarget("tabs://threads/owner/thread")).toBeNull();
    expect(readPromptLinkTarget("tabs://threads/owner%2Fother/thread?prompt=hi")).toBeNull();
  });

  it("rejects lookalike origins, credentials, and paths outside the prompt protocol", () => {
    for (const value of [
      "https://buildwithtabs.com.example/new?prompt=hi",
      "http://buildwithtabs.com/new?prompt=hi",
      "https://user@buildwithtabs.com/new?prompt=hi",
      "tabs://new:3123?prompt=hi",
      "tabs://app/index.html#prompt=hi",
      "tabs://new/elsewhere?prompt=hi",
      "https://buildwithtabs.com/downloads?prompt=hi",
    ])
      expect(readPromptLinkTarget(value)).toBeNull();
  });

  it("bounds prompts and removes hidden formatting while preserving emoji sequences", () => {
    expect(parseThreadLinkPrompt(promptSearch("A\u200B\u202E\u200DZ\r\n👩‍💻"))).toEqual({
      ok: true,
      value: { text: "AZ\n👩‍💻", hiddenCharacters: 3 },
    });
    expect(parseThreadLinkPrompt(promptSearch("\u200B"))).toMatchObject({ ok: false });
    expect(
      parseThreadLinkPrompt(promptSearch("x".repeat(PROMPT_LINK_MAX_PROMPT_LENGTH + 1))),
    ).toMatchObject({ ok: false });
  });

  it("parses only GitHub repositories and positive pull request numbers", () => {
    expect(parseNewThreadLink("pr=https%3A%2F%2Fgithub.com%2Fowner%2Frepo%2Fpull%2F42")).toEqual({
      ok: true,
      value: {
        kind: "pull-request",
        pullRequest: { owner: "owner", name: "repo", number: 42 },
        prompt: null,
      },
    });
    expect(parseNewThreadLink("pr=owner/repo/0")).toMatchObject({ ok: false });
    expect(parseNewThreadLink("prompt=hi&repo=https://other.example/owner/repo")).toMatchObject({
      ok: false,
    });
  });
});

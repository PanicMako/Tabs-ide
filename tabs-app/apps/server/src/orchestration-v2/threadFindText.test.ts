import { MessageId, ThreadId, TurnItemId } from "@tabs/contracts";
import { describe, expect, it } from "vitest";

import { matchThreadFindText } from "./threadFindText.ts";

const anchor = {
  sourceThreadId: ThreadId.make("thread"),
  sourceItemId: TurnItemId.make("item"),
  messageId: MessageId.make("message"),
};

describe("thread Find rendered text", () => {
  it("matches conversation titles and terminal labels without matching their transport text", () => {
    const user = { ...anchor, role: "user" as const };
    const conversation = "Read [Migration history](</env/thread-id#conversation>) next.";
    expect(
      matchThreadFindText(conversation, "Read Migration history next", user, false)?.snippet,
    ).toBe("Read Migration history next.");
    expect(matchThreadFindText(conversation, "thread-id", user, false)).toBeNull();

    const terminal = [
      "Inspect @my-shell:7-9.",
      "",
      "<terminal_context>",
      "- My Shell lines 7-9:",
      "  7 | private raw terminal output",
      "</terminal_context>",
    ].join("\n");
    expect(matchThreadFindText(terminal, "My Shell lines 7-9", user, false)?.occurrenceCount).toBe(
      1,
    );
    expect(matchThreadFindText(terminal, "private raw", user, false)).toBeNull();
  });

  it("finds visible review card metadata and comments instead of their wrapper", () => {
    const user = { ...anchor, role: "user" as const };
    const review = [
      '<review_comment sectionId="internal-review-42" sectionTitle="File Changes" filePath="/repo/src/main.ts" startIndex="0" endIndex="1" rangeLabel="lines 1–2">',
      "Handle the older record.",
      "```diff",
      "+new record",
      "```",
      "</review_comment>",
    ].join("\n");
    expect(
      matchThreadFindText(review, "repo/src/main.ts", user, false, { workspaceRoot: "/repo" })
        ?.snippet,
    ).toBe("repo/src/main.ts");
    expect(matchThreadFindText(review, "file changes · lines", user, false)?.occurrenceCount).toBe(
      1,
    );
    expect(matchThreadFindText(review, "older record", user, false)?.occurrenceCount).toBe(1);
    expect(matchThreadFindText(review, "internal-review-42", user, false)).toBeNull();
  });

  it("indexes the file chip's rendered label", () => {
    const assistant = { ...anchor, role: "assistant" as const };
    const response = "Open [**decorated label**](src/main.ts#L4) for details.";
    expect(
      matchThreadFindText(response, "Open main.ts for details", assistant, false, { cwd: "/repo" })
        ?.snippet,
    ).toBe("Open main.ts for details.");
    expect(
      matchThreadFindText(response, "decorated label", assistant, false, { cwd: "/repo" }),
    ).toBeNull();
  });

  it("disambiguates duplicate file-link basenames with parent suffixes", () => {
    const assistant = { ...anchor, role: "assistant" as const };
    const response = "Compare [](/repo/app/a/page.tsx) and [](/repo/app/b/page.tsx).";
    expect(
      matchThreadFindText(response, "page.tsx · app/a", assistant, false, { cwd: "/repo" })
        ?.occurrenceCount,
    ).toBe(1);
    expect(
      matchThreadFindText(response, "page.tsx · app/b", assistant, false, { cwd: "/repo" })
        ?.occurrenceCount,
    ).toBe(1);
    expect(
      matchThreadFindText("Open [](/repo/app/a/page.tsx).", "app/a", assistant, false, {
        cwd: "/repo",
      }),
    ).toBeNull();
  });

  it("finds only visible chip labels, counting each streamed occurrence", () => {
    const assistant = { ...anchor, role: "assistant" as const };
    const response = [
      "Compare `app/a/page.tsx:4:2` with ![hidden alt](app/b/page.tsx#L5).",
      "",
      "[page.tsx][other] then `app/a/page.tsx:8`.",
      "",
      "[other]: app/c/page.tsx",
      "",
      "![preview](app/d/page.png) ![external](//example.com/page.tsx)",
      "",
      "[`app/d/page.tsx`](https://example.com) `example.com/a.ts`",
      "",
      "```text",
      "`app/f/page.tsx`",
      "```",
    ].join("\n");
    for (const streaming of [false, true]) {
      const find = (query: string) =>
        matchThreadFindText(response, query, assistant, streaming, { cwd: "/repo" });
      expect(find("page.tsx · app/a")?.occurrenceCount).toBe(2);
      expect(find("page.tsx · app/b")?.snippet).toBe(
        "Compare page.tsx · app/a with page.tsx · app/b.",
      );
      expect(find("page.tsx · app/c")?.occurrenceCount).toBe(1);
      expect(find("page.tsx · app/d")).toBeNull();
      expect(find("hidden alt")).toBeNull();
      expect(find("example.com/a.ts")?.occurrenceCount).toBe(1);
      expect(find("app/f/page.tsx")?.occurrenceCount).toBe(1);
      expect(find("4:2")).toBeNull();
    }
  });

  it("indexes Codex artifact template display names and labels without raw directive syntax", () => {
    const assistant = { ...anchor, role: "assistant" as const };
    const response = [
      "Try this template:",
      '::artifact-template{artifact_kind="document" display_name="Project Brief" skill_directory="/skills/doc" skill_name="artifact-template-doc"}',
      "```text",
      '::artifact-template{artifact_kind="document" display_name="CodeLiteral" skill_directory="/skills/doc" skill_name="artifact-template-code"}',
      "```",
    ].join("\n");
    expect(matchThreadFindText(response, "Project Brief", assistant, false)?.occurrenceCount).toBe(
      1,
    );
    expect(
      matchThreadFindText(response, "Document template", assistant, false)?.occurrenceCount,
    ).toBe(1);
    expect(matchThreadFindText(response, "artifact-template-doc", assistant, false)).toBeNull();
    expect(matchThreadFindText(response, "CodeLiteral", assistant, false)?.occurrenceCount).toBe(1);
  });

  it("expands inline skills in prose when skills are provided, while keeping code and plans literal", () => {
    const assistant = { ...anchor, role: "assistant" as const };
    const user = { ...anchor, role: "user" as const };
    const plan = { ...anchor, role: "plan" as const, planId: "plan" as never };
    const skills = [{ name: "code-review", displayName: "Code Review" }];
    const text = "Run $code-review for $5 and keep `$code-review` literal.";

    expect(
      matchThreadFindText(text, "Code Review", assistant, false, { skills })?.occurrenceCount,
    ).toBe(1);
    expect(
      matchThreadFindText(text, "$code-review", assistant, false, { skills })?.occurrenceCount,
    ).toBe(1);
    expect(matchThreadFindText(text, "Code Review", user, false, { skills })?.occurrenceCount).toBe(
      1,
    );
    expect(matchThreadFindText(text, "Code Review", plan, false, { skills })).toBeNull();
  });

  it("matches fallback skill labels across inline formatting and skips links, code and headings", () => {
    const assistant = { ...anchor, role: "assistant" as const };
    const skills = [{ name: "code-review" }];
    const text = [
      "Try **$code-review** next",
      "",
      "- $code-review",
      "",
      "[$code-review](https://example.com)",
      "",
      "`echo $code-review now`",
      "",
      "# $code-review",
    ].join("\n");
    expect(
      matchThreadFindText(text, "Try Code Review next", assistant, false, { skills })?.snippet,
    ).toBe("Try Code Review next");
    expect(
      matchThreadFindText(text, "Code Review", assistant, false, { skills })?.occurrenceCount,
    ).toBe(2);
    expect(
      matchThreadFindText(text, "$code-review", assistant, false, { skills })?.occurrenceCount,
    ).toBe(3);
  });

  it("finds skill labels beside embedded terminal context and preserves user code", () => {
    const user = { ...anchor, role: "user" as const };
    const skills = [{ name: "code-review", displayName: "Review Code" }];
    const text = [
      "Run $code-review on @my-shell:7-9 and keep `echo $code-review now` literal.",
      "",
      "<terminal_context>",
      "- My Shell lines 7-9:",
      "  7 | raw output",
      "</terminal_context>",
    ].join("\n");
    expect(
      matchThreadFindText(text, "Review Code on My Shell lines", user, false, { skills })
        ?.occurrenceCount,
    ).toBe(1);
    expect(
      matchThreadFindText(text, "$code-review", user, false, { skills })?.occurrenceCount,
    ).toBe(1);
  });

  it("indexes mermaid fence source and preserves streaming empty counts", () => {
    const assistant = { ...anchor, role: "assistant" as const };
    const mermaid = "```mermaid\ngraph TD\n  Alpha --> Beta\n```";
    expect(matchThreadFindText(mermaid, "Alpha", assistant, false)?.occurrenceCount).toBe(1);
    expect(matchThreadFindText(mermaid, "Alpha", assistant, true)?.occurrenceCount).toBe(1);
    expect(matchThreadFindText("", "empty", assistant, true)).toBeNull();
    expect(matchThreadFindText("", "empty", assistant, false)?.occurrenceCount).toBe(1);
  });
});

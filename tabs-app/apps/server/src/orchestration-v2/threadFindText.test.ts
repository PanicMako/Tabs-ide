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
});

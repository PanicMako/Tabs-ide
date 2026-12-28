import { PeerRemoteChildAnswerInput } from "@tabs/contracts";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vitest";

describe("remote delegation contract runtime", () => {
  it("loads and decodes a scoped answer in the web app runtime", () => {
    const decode = Schema.decodeUnknownSync(PeerRemoteChildAnswerInput);
    expect(
      decode({
        parentThreadId: "thread:parent",
        taskId: "task:remote",
        environmentId: "environment:remote",
        threadId: "thread:child",
        requestId: "task:remote",
        runtimeRequestId: "request:question",
        answers: { question: { answers: ["fixture answer"] } },
      }),
    ).toMatchObject({ taskId: "task:remote", requestId: "task:remote" });
  });
});

import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import {
  WorkflowRunsSubscribeInput,
  WorkflowRunsUpdate,
  WorkflowSignalInput,
  WorkflowStoreSetInput,
} from "./workflow.ts";

const decodeUpdate = Schema.decodeUnknownSync(WorkflowRunsUpdate);
const encodeInput = Schema.encodeSync(WorkflowRunsSubscribeInput);
// The input of a server from before `changes`.
const decodeOlderInput = Schema.decodeUnknownSync(Schema.Struct({}));

describe("workflows.subscribe across versions", () => {
  it("reads a whole list from a server that does not send changes", () => {
    const list = { workflows: [], runs: [], questions: [] };
    expect(decodeUpdate(list)).toEqual(list);
  });

  it("asks for changes in a way an older server ignores", () => {
    expect(() => decodeOlderInput(encodeInput({ changes: true }))).not.toThrow();
  });
});

describe("workflow command inputs", () => {
  const decodeSignal = Schema.decodeUnknownSync(WorkflowSignalInput);

  it("requires a complete signal address and preserves exact wait and channel names", () => {
    for (const address of [
      { _tag: "run", runId: "run-1", wait: " poll " },
      { _tag: "channel", workflow: "review", channel: " pr-1 " },
    ]) {
      expect(decodeSignal({ address, value: null })).toEqual({ address, value: null });
    }
    expect(() => decodeSignal({ address: { _tag: "run", runId: "run-1" }, value: 1 })).toThrow();
    expect(() =>
      decodeSignal({ address: { _tag: "channel", workflow: "review", channel: " " }, value: 1 }),
    ).toThrow();
  });

  it("keeps whitespace in store keys and supports JSON null", () => {
    const decode = Schema.decodeUnknownSync(WorkflowStoreSetInput);
    expect(decode({ key: " flag ", value: null })).toEqual({ key: " flag ", value: null });
    expect(() => decode({ key: " ", value: true })).toThrow();
    expect(() => decode({ key: "flag" })).toThrow();
  });
});

import { afterEach, expect, it, vi } from "vitest";
import {
  enqueuePromptLink,
  finishPromptLink,
  listenForDesktopPromptLinks,
  readPendingPromptLink,
} from "./promptLinkInbox";

function pendingBatch() {
  let resolve!: (urls: string[]) => void;
  const promise = new Promise<string[]>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

function consume() {
  const target = readPendingPromptLink();
  if (target) finishPromptLink(target);
  return target;
}

afterEach(() => {
  while (consume()) {
    /* reset the inbox */
  }
});

it("subscribes before its initial drain and drains a publication during IPC", async () => {
  const firstTake = pendingBatch();
  const take = vi
    .fn()
    .mockReturnValueOnce(firstTake.promise)
    .mockResolvedValueOnce(["tabs://new?prompt=second"]);
  const unsubscribe = vi.fn();
  let notify!: () => void;
  const dispose = listenForDesktopPromptLinks({
    onPromptLinksPending(listener) {
      expect(take).not.toHaveBeenCalled();
      notify = listener;
      return unsubscribe;
    },
    takePendingPromptLinks: take,
  });
  notify();
  expect(take).toHaveBeenCalledOnce();
  firstTake.resolve(["tabs://new?prompt=first"]);
  await vi.waitFor(() => expect(take).toHaveBeenCalledTimes(2));
  expect(consume()).toEqual({ kind: "new", search: "?prompt=first" });
  expect(consume()).toEqual({ kind: "new", search: "?prompt=second" });
  expect(consume()).toBeNull();
  dispose();
  expect(unsubscribe).toHaveBeenCalledOnce();
});

it("keeps a batch already removed by IPC when the receiver disconnects", async () => {
  const taken = pendingBatch();
  const dispose = listenForDesktopPromptLinks({ takePendingPromptLinks: () => taken.promise });
  dispose();
  taken.resolve(["https://buildwithtabs.com/new#prompt=kept"]);
  await vi.waitFor(() =>
    expect(readPendingPromptLink()).toEqual({ kind: "new", search: "prompt=kept" }),
  );
});

it("does not claim a lookalike host or a regular web link", () => {
  expect(enqueuePromptLink("https://buildwithtabs.com.example/new?prompt=untrusted")).toBe(false);
  expect(enqueuePromptLink("https://buildwithtabs.com/download")).toBe(false);
  expect(readPendingPromptLink()).toBeNull();
});

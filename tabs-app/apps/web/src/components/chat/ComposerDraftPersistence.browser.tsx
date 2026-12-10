import { ThreadId } from "@tabs/contracts";
import { expect, it, vi } from "vitest";
import { COMPOSER_DRAFT_STORAGE_KEY, useComposerDraftStore } from "../../composerDraftStore";

it("preserves drafts from another window when the current window edits and deletes its own", async () => {
  const edited = ThreadId.makeUnsafe("local-edited");
  const removed = ThreadId.makeUnsafe("local-removed");
  const external = ThreadId.makeUnsafe("other-window");
  const key = COMPOSER_DRAFT_STORAGE_KEY;
  const oldStorage = localStorage.getItem(key);
  const oldState = useComposerDraftStore.getState();
  vi.useFakeTimers();
  try {
    localStorage.removeItem(key);
    useComposerDraftStore.getState().setPrompt(removed, "delete this draft");
    await vi.advanceTimersByTimeAsync(300);
    const otherWindowSave = JSON.parse(localStorage.getItem(key)!);
    otherWindowSave.state.draftsByThreadId[external] = {
      prompt: "saved by the other window",
      attachments: [],
    };
    localStorage.setItem(key, JSON.stringify(otherWindowSave));
    useComposerDraftStore.getState().setPrompt(edited, "saved by this window");
    useComposerDraftStore.getState().clearComposerContent(removed);
    await vi.advanceTimersByTimeAsync(300);
    const saved = JSON.parse(localStorage.getItem(key)!).state.draftsByThreadId;
    expect(saved[edited].prompt).toBe("saved by this window");
    expect(saved[external].prompt).toBe("saved by the other window");
    expect(saved[removed]).toBeUndefined();
  } finally {
    useComposerDraftStore.setState(oldState, true);
    await vi.advanceTimersByTimeAsync(300);
    vi.useRealTimers();
    if (oldStorage === null) localStorage.removeItem(key);
    else localStorage.setItem(key, oldStorage);
    await useComposerDraftStore.persist.rehydrate();
  }
});

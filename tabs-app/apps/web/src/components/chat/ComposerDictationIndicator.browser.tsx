import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";

import {
  applyLanguageSetting,
  getLatestLocaleReadyPromise,
  resetI18nForTesting,
} from "~/i18n/runtime";
import { appAtomRegistry } from "~/state/atomRegistry";
import { clientSettingsAtom } from "~/state/settings";
import { useComposerDictationSession } from "~/speech/composerDictationSession";
import { ComposerDictationIndicator } from "~/components/chat/ComposerDictationIndicator";

const { stop, skip, cancel } = vi.hoisted(() => ({
  stop: vi.fn(async () => {}),
  skip: vi.fn(),
  cancel: vi.fn(),
}));

vi.mock("~/speech/composerDictationSession", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/speech/composerDictationSession")>()),
  stopComposerDictation: stop,
  skipComposerDictationCleanup: skip,
  cancelComposerDictation: cancel,
}));

it("localizes offscreen dictation actions and updates the status as the draft is processed", async () => {
  const settings = appAtomRegistry.get(clientSettingsAtom);
  const initialSession = useComposerDictationSession.getState();
  const open = vi.fn();
  useComposerDictationSession.setState({
    ownerKey: "other-thread",
    label: "Conversation title",
    open,
    presented: false,
    state: { phase: "recording", error: null, errorAction: null },
  });
  const screen = await render(<ComposerDictationIndicator />);
  try {
    appAtomRegistry.set(clientSettingsAtom, { ...settings, language: "ja" });
    applyLanguageSetting();
    await getLatestLocaleReadyPromise();
    const indicator = page.getByRole("group", { name: "別の会話で音声入力中" });
    await expect.element(indicator.getByRole("status")).toHaveTextContent("録音中");
    await indicator.getByRole("button", { name: "Conversation title" }).click();
    expect(open).toHaveBeenCalledOnce();
    await indicator.getByRole("button", { name: "音声入力を完了" }).click();
    expect(stop).toHaveBeenCalledWith("other-thread");

    useComposerDictationSession.setState({
      state: { phase: "post-processing", error: null, errorAction: null },
    });
    await expect.element(indicator.getByRole("status")).toHaveTextContent("文字起こしを整形中");
    await indicator.getByRole("button", { name: "元の文字起こしを使う" }).click();
    expect(skip).toHaveBeenCalledWith("other-thread");
    await indicator.getByRole("button", { name: "音声入力をキャンセル" }).click();
    expect(cancel).toHaveBeenCalledWith("other-thread");
  } finally {
    await screen.unmount();
    useComposerDictationSession.setState(initialSession);
    appAtomRegistry.set(clientSettingsAtom, settings);
    resetI18nForTesting();
  }
});

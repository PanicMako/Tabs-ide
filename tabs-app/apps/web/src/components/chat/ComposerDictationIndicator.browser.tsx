import "../../index.css";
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

vi.mock("../../env", () => ({ isElectron: true }));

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

it("keeps dictation actions clear of the native caption buttons at narrow widths", async () => {
  await page.viewport(424, 360);
  const initialSession = useComposerDictationSession.getState();
  const originalOverlay = Object.getOwnPropertyDescriptor(navigator, "windowControlsOverlay");
  Object.defineProperty(navigator, "windowControlsOverlay", {
    configurable: true,
    value: Object.assign(new EventTarget(), {
      visible: true,
      getTitlebarAreaRect: () => ({ x: 0, y: 0, width: window.innerWidth - 110, height: 46 }),
    }),
  });
  vi.stubGlobal("desktopBridge", { getClientPlatform: () => "win32" });
  useComposerDictationSession.setState({
    ownerKey: "dictation-thread",
    label: "A long conversation name that should fit without covering window buttons",
    open: vi.fn(),
    presented: false,
    state: { phase: "recording", error: null, errorAction: null },
  });
  const view = await render(<ComposerDictationIndicator />);
  try {
    const finish = page.getByRole("button", { name: "Finish dictation" });
    const abort = page.getByRole("button", { name: "Cancel dictation" });
    for (const control of [finish, abort]) {
      const bounds = control.element().getBoundingClientRect();
      expect(bounds.top >= 46 || bounds.right <= window.innerWidth - 110).toBe(true);
    }
    await finish.click();
    expect(stop).toHaveBeenCalledWith("dictation-thread");
  } finally {
    await view.unmount();
    useComposerDictationSession.setState(initialSession);
    if (originalOverlay) Object.defineProperty(navigator, "windowControlsOverlay", originalOverlay);
    else Reflect.deleteProperty(navigator, "windowControlsOverlay");
    vi.unstubAllGlobals();
  }
});

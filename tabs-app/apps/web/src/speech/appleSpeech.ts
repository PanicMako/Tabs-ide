import type { DesktopAppleSpeechStatus } from "@tabs/contracts";
import { useSyncExternalStore } from "react";

const emptyLocales: readonly string[] = [];
const unavailableStatus: DesktopAppleSpeechStatus = {
  supported: false,
  available: false,
  reason: "unsupported-platform",
  platform: "web",
  macosSupported: false,
  helperPresent: false,
  microphonePermission: "unsupported",
  locales: emptyLocales,
};

let statusSnapshot: DesktopAppleSpeechStatus = unavailableStatus;
let probe: Promise<void> | undefined;
const listeners = new Set<() => void>();

function notifyListeners() {
  listeners.forEach((notify) => notify());
}

export function readAppleSpeechLocales(): readonly string[] {
  return statusSnapshot.locales;
}

export function readAppleSpeechStatus(): DesktopAppleSpeechStatus {
  return statusSnapshot;
}

export function supportsAppleSpeechLocale(available: readonly string[], locale: string): boolean {
  const language = locale.toLowerCase().split(/[-_]/)[0];
  if (!language) return false;
  return available.some((candidate) => candidate.toLowerCase().split(/[-_]/)[0] === language);
}

export function resolveAppleSpeechLocale(
  available: readonly string[],
  preference: string,
  system: readonly string[],
): string | undefined {
  if (preference !== "auto" && supportsAppleSpeechLocale(available, preference)) {
    return preference;
  }
  return system.find((locale) => supportsAppleSpeechLocale(available, locale)) ?? system[0];
}

function statusesEqual(a: DesktopAppleSpeechStatus, b: DesktopAppleSpeechStatus): boolean {
  if (
    a.supported !== b.supported ||
    a.available !== b.available ||
    a.reason !== b.reason ||
    a.platform !== b.platform ||
    a.macosSupported !== b.macosSupported ||
    a.helperPresent !== b.helperPresent ||
    a.microphonePermission !== b.microphonePermission ||
    a.locales.length !== b.locales.length
  ) {
    return false;
  }
  return a.locales.every((locale, index) => locale === b.locales[index]);
}

function setStatusSnapshot(next: DesktopAppleSpeechStatus) {
  if (statusesEqual(statusSnapshot, next)) return;
  statusSnapshot = next;
  notifyListeners();
}

export function refreshAppleSpeechStatus(): Promise<void> {
  const appleSpeech = typeof window !== "undefined" ? window.desktopBridge?.appleSpeech : undefined;
  if (!appleSpeech) {
    setStatusSnapshot(unavailableStatus);
    return Promise.resolve();
  }
  if (!probe) {
    probe = appleSpeech
      .getStatus()
      .then((next) => {
        setStatusSnapshot(next);
      })
      .catch(() => undefined)
      .finally(() => {
        probe = undefined;
      });
  }
  return probe;
}

export async function requestAppleSpeechMicrophonePermission(): Promise<boolean> {
  const appleSpeech = typeof window !== "undefined" ? window.desktopBridge?.appleSpeech : undefined;
  if (!appleSpeech) return false;
  try {
    const granted = await appleSpeech.requestMicrophonePermission();
    await refreshAppleSpeechStatus();
    return granted;
  } catch {
    return false;
  }
}

export function resetAppleSpeechStoreForTests(): void {
  statusSnapshot = unavailableStatus;
  probe = undefined;
  listeners.clear();
}

function subscribe(listener: () => void) {
  const onFocus = () => {
    void refreshAppleSpeechStatus();
  };
  if (listeners.size === 0 && typeof window !== "undefined") {
    window.addEventListener("focus", onFocus);
  }
  listeners.add(listener);
  void refreshAppleSpeechStatus();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && typeof window !== "undefined") {
      window.removeEventListener("focus", onFocus);
    }
  };
}

/** Apple Speech runs only in the desktop app on macOS 26 or later. */
export function useAppleSpeechLocales(): readonly string[] {
  return useSyncExternalStore(subscribe, readAppleSpeechLocales, () => emptyLocales);
}

/** Reports desktop Apple Speech capability and macOS microphone permission status. */
export function useAppleSpeechStatus(): DesktopAppleSpeechStatus {
  return useSyncExternalStore(subscribe, readAppleSpeechStatus, () => unavailableStatus);
}

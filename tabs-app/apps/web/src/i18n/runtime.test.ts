import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_CLIENT_SETTINGS } from "@tabs/contracts/settings";

import { appAtomRegistry } from "../state/atomRegistry";
import { clientSettingsAtom } from "../state/settings";
import { getActiveLocale, m, msg, resolveMessage } from "./messages";
import {
  applyLanguageSetting,
  getI18nSnapshot,
  getLatestLocaleReadyPromise,
  resetI18nForTesting,
} from "./runtime";

describe("i18n runtime and English fallback", () => {
  const originalWindow = (globalThis as any).window;
  const originalDocument = (globalThis as any).document;

  beforeEach(() => {
    resetI18nForTesting();
    appAtomRegistry.set(clientSettingsAtom, DEFAULT_CLIENT_SETTINGS);
    (globalThis as any).document = { documentElement: { lang: "en" } };
  });

  afterEach(() => {
    resetI18nForTesting();
    appAtomRegistry.set(clientSettingsAtom, DEFAULT_CLIENT_SETTINGS);
    if (originalWindow === undefined) {
      delete (globalThis as any).window;
    } else {
      (globalThis as any).window = originalWindow;
    }
    if (originalDocument === undefined) {
      delete (globalThis as any).document;
    } else {
      (globalThis as any).document = originalDocument;
    }
  });

  it("loads a bundled catalog, translates known strings, and falls back to English for missing keys", async () => {
    appAtomRegistry.set(clientSettingsAtom, { ...DEFAULT_CLIENT_SETTINGS, language: "de" });
    applyLanguageSetting();
    await getLatestLocaleReadyPromise();

    expect(getActiveLocale()).toBe("de");
    expect(getI18nSnapshot().locale).toBe("de");
    expect(document.documentElement.lang).toBe("de");
    expect(m(msg("Settings"))).toBe("Einstellungen");
    expect(m(msg("Untranslated Fallback String"))).toBe("Untranslated Fallback String");
    expect(resolveMessage("Loading {section}", { section: "General" })).toContain("General");
  });

  it("keeps English active and retries when a catalog load fails", async () => {
    const loader = vi
      .fn<(locale: string) => Promise<Record<string, string>>>()
      .mockRejectedValueOnce(new Error("network failure"))
      .mockResolvedValueOnce({ Settings: "Paramètres" });

    appAtomRegistry.set(clientSettingsAtom, { ...DEFAULT_CLIENT_SETTINGS, language: "fr" });
    applyLanguageSetting(loader);
    await getLatestLocaleReadyPromise();

    expect(getActiveLocale()).toBe("en");
    expect(m(msg("Settings"))).toBe("Settings");

    applyLanguageSetting(loader);
    await getLatestLocaleReadyPromise();

    expect(getActiveLocale()).toBe("fr");
    expect(m(msg("Settings"))).toBe("Paramètres");
  });

  it("resolves system language via desktopBridge.getPreferredSystemLanguages", async () => {
    (globalThis as any).window = {
      desktopBridge: {
        getPreferredSystemLanguages: () => ["pt-BR", "en-US"],
      },
    };
    appAtomRegistry.set(clientSettingsAtom, { ...DEFAULT_CLIENT_SETTINGS, language: "system" });
    applyLanguageSetting();
    await getLatestLocaleReadyPromise();

    expect(getActiveLocale()).toBe("pt-BR");
    expect(m(msg("Settings"))).toBe("Configurações");
  });
});

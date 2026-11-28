import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_CLIENT_SETTINGS } from "@tabs/contracts/settings";

import { appAtomRegistry } from "../state/atomRegistry";
import { clientSettingsAtom } from "../state/settings";
import { SUPPORTED_LOCALES } from "./locales";
import { getActiveLocale, m, msg, resolveMessage } from "./messages";
import {
  applyLanguageSetting,
  getI18nSnapshot,
  getLatestLocaleReadyPromise,
  resetI18nForTesting,
} from "./runtime";

const placeholdersOf = (text: string) =>
  [...text.matchAll(/\{([A-Za-z0-9_]+)\}/g)].map((match) => match[1]).toSorted();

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

  it.each(SUPPORTED_LOCALES.filter((locale) => locale !== "en"))(
    "loads conversation control templates with their placeholders in %s",
    async (locale) => {
      appAtomRegistry.set(clientSettingsAtom, { ...DEFAULT_CLIENT_SETTINGS, language: locale });
      applyLanguageSetting();
      await getLatestLocaleReadyPromise();

      const catalog = getI18nSnapshot().translations[locale];
      expect(catalog).toBeDefined();
      for (const label of [
        "Annotate browser preview",
        "Attach to chat",
        "Comment",
        "Describe what should change…",
        "Dictated text is too long",
        "Open full editor",
        "Open the full editor to set up voice input.",
        "Agent feedback",
        "Check for updates",
        "Clone protocol",
        "Earlier steps are not shown.",
        "No transcript yet.",
        "Read only. These subagents cannot take messages.",
        "Subagent work",
        "The provider has no record of which subagents this call started.",
      ]) {
        expect(catalog?.[label], label).toEqual(expect.any(String));
      }
      const templates = [
        ["Mode and access: {mode}, {access}", { mode: "MODE", access: "ACCESS" }],
        ["{mode} — click to change", { mode: "MODE" }],
        ["{mode}. {description}", { mode: "MODE", description: "DESCRIPTION" }],
        ["{workspace}: {description}", { workspace: "WORKSPACE", description: "DESCRIPTION" }],
        ["Saved drafts: {count}", { count: 12 }],
        ["{speaker} · {count} characters", { speaker: "SPEAKER", count: 12 }],
        ["Account {number}", { number: 12 }],
        ["Forget {name}", { name: "MICROPHONE" }],
        ["Move {name} up", { name: "MICROPHONE" }],
        ["Move {name} down", { name: "MICROPHONE" }],
        ["Turn {turn} · {what}", { turn: 12, what: "TASK" }],
        ["Saved drafts ({shortcut} saves the current one)", { shortcut: "⌘S" }],
        ["Drafts ({count})", { count: 12 }],
        ["{status} · {count} tasks", { status: "STATUS", count: 12 }],
        ["{status} · {task}", { status: "STATUS", task: "bun run dev" }],
        ["Could not stop background work. {error}", { error: "RPC error" }],
        ["Dictate ({shortcut})", { shortcut: "⌘D" }],
        ["Downloading {percent}%", { percent: 45 }],
        ['Apple Speech does not support "{language}" on this Mac.', { language: "ja" }],
      ] as const;
      for (const [source, variables] of templates) {
        const translation = catalog?.[source];
        expect(translation, source).toBeDefined();
        expect(placeholdersOf(translation!), source).toEqual(placeholdersOf(source));
        const interpolated = m(msg(source), variables);
        for (const value of Object.values(variables)) {
          expect(interpolated, source).toContain(String(value));
        }
        expect(placeholdersOf(interpolated), source).toEqual([]);
      }
    },
  );

  it("keeps all nine locale catalogs in key and placeholder parity for Settings Connections and Source Control", async () => {
    const nonEnglishLocales = SUPPORTED_LOCALES.filter((locale) => locale !== "en");
    const catalogs = await Promise.all(
      nonEnglishLocales.map(async (locale) => {
        const mod = (await import(`./translations/${locale}.json`)) as {
          default: Record<string, string>;
        };
        return [locale, mod.default] as const;
      }),
    );

    const expectedKeys = Object.keys(catalogs[0]![1]).toSorted();

    for (const [locale, catalog] of catalogs) {
      expect(Object.keys(catalog).toSorted(), `key parity for ${locale}`).toEqual(expectedKeys);
      for (const [source, translation] of Object.entries(catalog)) {
        expect(
          translation.trim().length,
          `non-empty translation for ${locale}:${source}`,
        ).toBeGreaterThan(0);
        expect(placeholdersOf(translation), `placeholders for ${locale}:${source}`).toEqual(
          placeholdersOf(source),
        );
      }
    }

    appAtomRegistry.set(clientSettingsAtom, { ...DEFAULT_CLIENT_SETTINGS, language: "ja" });
    applyLanguageSetting();
    await getLatestLocaleReadyPromise();

    expect(m(msg("Version Control"))).toBe("バージョン管理");
    expect(m(msg("Atlassian account email"))).toBe("Atlassian アカウントのメールアドレス");
    expect(m(msg("GitCafe access token"))).toBe("GitCafe アクセストークン");
    expect(m(msg("Message box"))).toBe("メッセージ欄");
    expect(m(msg("Linked environments"))).toBe("リンクされた環境");
    expect(
      m(msg("Authenticated as {account}. Pull request and issue integrations are enabled."), {
        account: "octocat",
      }),
    ).toBe("octocat として認証済みです。プルリクエストとイシューの連携が有効です。");
  });
});

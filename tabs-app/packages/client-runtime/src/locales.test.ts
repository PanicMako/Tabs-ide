import { describe, expect, it } from "vitest";

import {
  nativeLanguageName,
  resolveLocale,
  resolveLocaleSelection,
  SYSTEM_LANGUAGE,
} from "./locales";

const SUPPORTED = ["en", "de", "es", "fr", "ja", "ko", "pt-BR", "ru", "sv", "zh"] as const;

describe("nativeLanguageName", () => {
  it("returns native names for bundled locales and echoes unknown tags", () => {
    expect(nativeLanguageName("en")).toBe("English");
    expect(nativeLanguageName("de")).toBe("Deutsch");
    expect(nativeLanguageName("pt-BR")).toBe("Português (Brasil)");
    expect(nativeLanguageName("zh")).toBe("中文（简体）");
    expect(nativeLanguageName("nl-NL")).toBe("nl-NL");
  });
});

describe("resolveLocale", () => {
  it("uses an explicit supported locale directly", () => {
    expect(resolveLocale("fr", ["en-US"], SUPPORTED, "en")).toBe("fr");
  });

  it("follows system locales when set to system or unknown value", () => {
    expect(resolveLocale(SYSTEM_LANGUAGE, ["de-AT", "en-US"], SUPPORTED, "en")).toBe("de");
    expect(resolveLocale("xx-YY", ["pt-BR"], SUPPORTED, "en")).toBe("pt-BR");
    expect(resolveLocale(SYSTEM_LANGUAGE, ["nl-NL"], SUPPORTED, "en")).toBe("en");
  });

  it("does not map Traditional Chinese tags onto Simplified Chinese", () => {
    expect(resolveLocale(SYSTEM_LANGUAGE, ["zh-TW", "ja-JP"], SUPPORTED, "en")).toBe("ja");
    expect(resolveLocale(SYSTEM_LANGUAGE, ["zh-Hant-HK"], SUPPORTED, "en")).toBe("en");
    expect(resolveLocale(SYSTEM_LANGUAGE, ["zh-CN"], SUPPORTED, "en")).toBe("zh");
  });
});

describe("resolveLocaleSelection", () => {
  it("preserves regional system formatting tag while mapping to base catalog", () => {
    expect(resolveLocaleSelection(SYSTEM_LANGUAGE, ["de_AT", "en-US"], SUPPORTED, "en")).toEqual({
      catalogLocale: "de",
      formattingLocale: "de-AT",
    });
  });
});

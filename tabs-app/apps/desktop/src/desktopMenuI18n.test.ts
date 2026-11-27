import { describe, expect, it } from "vitest";

import { resolveDesktopMenuLocale, translateDesktopMenu } from "./desktopMenuI18n";

describe("desktopMenuI18n", () => {
  it("defaults to English when no language preference has been saved", () => {
    expect(resolveDesktopMenuLocale(null, ["de-DE"])).toBe("en");
    expect(resolveDesktopMenuLocale(undefined, ["ja-JP"])).toBe("en");
  });

  it("resolves system language against OS preferred languages with English fallback", () => {
    expect(resolveDesktopMenuLocale("system", ["de-AT", "en-US"])).toBe("de");
    expect(resolveDesktopMenuLocale("system", ["zh-TW", "en-US"])).toBe("en");
    expect(resolveDesktopMenuLocale("system", ["nl-NL"])).toBe("en");
  });

  it("translates menu labels with interpolation and preserves English fallback", () => {
    expect(translateDesktopMenu("de", "Settings...")).toBe("Einstellungen...");
    expect(translateDesktopMenu("ja", "Go to Tab {index}", { index: 3 })).toBe("タブ 3 に移動");
    expect(translateDesktopMenu("de", "Unknown Menu Item")).toBe("Unknown Menu Item");
    expect(translateDesktopMenu("en", "New Tab")).toBe("New Tab");
  });
});

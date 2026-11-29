import { describe, expect, it } from "vitest";
import indexHtml from "../index.html?raw";
import {
  ENVIRONMENT_THEMES_STORAGE_KEY,
  THEME_APPEARANCE_MODE_STORAGE_KEY,
  THEME_HALVES_STORAGE_KEY,
  THEME_STORAGE_KEY,
} from "./hooks/useTheme";

function runBootScript(input: {
  readonly systemDark: boolean;
  readonly storage: Record<string, string>;
}) {
  const scriptMatch = indexHtml.match(/<script>\s*([\s\S]*?)<\/script>/);
  if (!scriptMatch?.[1]) {
    throw new Error("Inline theme boot script not found in index.html");
  }

  const classes = new Set<string>();
  const style: Record<string, string> = {};
  const mockDocument = {
    documentElement: {
      classList: {
        toggle: (cls: string, force?: boolean) => {
          const next = force === undefined ? !classes.has(cls) : force;
          if (next) classes.add(cls);
          else classes.delete(cls);
          return next;
        },
        contains: (cls: string) => classes.has(cls),
      },
      style,
    },
  };
  const mockWindow = {
    matchMedia: () => ({ matches: input.systemDark }),
  };
  const mockStorage = {
    getItem: (key: string) => (key in input.storage ? input.storage[key]! : null),
  };

  const fn = new Function("window", "document", "localStorage", scriptMatch[1]);
  fn(mockWindow, mockDocument, mockStorage);
  return {
    dark: classes.has("dark"),
    colorScheme: style.colorScheme,
  };
}

describe("index.html theme boot script", () => {
  it("respects explicit per-device appearance mode over legacy tabs:theme palette", () => {
    const result = runBootScript({
      systemDark: true,
      storage: {
        [THEME_STORAGE_KEY]: "dracula",
        [THEME_APPEARANCE_MODE_STORAGE_KEY]: "light",
      },
    });
    expect(result).toEqual({ dark: false, colorScheme: "light" });
  });

  it("infers appearance from older device records including retired light themes", () => {
    expect(
      runBootScript({
        systemDark: true,
        storage: { [THEME_STORAGE_KEY]: "linen" },
      }),
    ).toEqual({ dark: false, colorScheme: "light" });

    expect(
      runBootScript({
        systemDark: false,
        storage: { [THEME_STORAGE_KEY]: "paper" },
      }),
    ).toEqual({ dark: false, colorScheme: "light" });

    expect(
      runBootScript({
        systemDark: false,
        storage: { [THEME_STORAGE_KEY]: "fog" },
      }),
    ).toEqual({ dark: false, colorScheme: "light" });

    expect(
      runBootScript({
        systemDark: false,
        storage: { [THEME_STORAGE_KEY]: "dracula" },
      }),
    ).toEqual({ dark: true, colorScheme: "dark" });
  });

  it("uses cached environment theme appearance and halves when booting", () => {
    const result = runBootScript({
      systemDark: false,
      storage: {
        [THEME_STORAGE_KEY]: "environment:day-theme",
        [ENVIRONMENT_THEMES_STORAGE_KEY]: JSON.stringify([
          { id: "day-theme", name: "Day", appearance: "light", accent: "#000", canvas: "#fff" },
        ]),
        [THEME_HALVES_STORAGE_KEY]: JSON.stringify({
          light: "environment:day-theme",
          dark: "dracula",
        }),
      },
    });
    expect(result).toEqual({ dark: false, colorScheme: "light" });
  });
});

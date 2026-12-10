import { expect, it } from "vitest";
import { readFirstPaintSplashSettings } from "./startupSplashSettings";

it("uses persisted loader appearance without loading the settings or router graph", () => {
  expect(
    readFirstPaintSplashSettings({
      getItem: () =>
        JSON.stringify({
          splashLoaderStyle: "solari",
          splashLoaderPalette: "block",
          splashLoaderTheme: "light",
        }),
    }),
  ).toEqual({ loader: "solari", palette: "block", theme: "light" });
});

it.each([null, "{invalid", "null", "42", '{"splashLoaderStyle":"unknown"}'])(
  "uses the mascot for missing or invalid startup appearance: %s",
  (value) => {
    expect(readFirstPaintSplashSettings({ getItem: () => value })).toEqual({
      loader: "mascot",
      palette: "mono",
      theme: "system",
    });
  },
);

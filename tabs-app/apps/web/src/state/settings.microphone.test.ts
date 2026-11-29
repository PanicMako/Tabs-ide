import { afterEach, expect, it, vi } from "vitest";

import { preferredMicrophoneId } from "../speech/microphoneOrder";
import { appAtomRegistry } from "./atomRegistry";
import { clientSettingsAtom, hydrateClientSettings, updateClientSettings } from "./settings";

function hydrate(input: Record<string, unknown>) {
  const values = new Map([["tabs:client-settings:v1", JSON.stringify(input)]]);
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    },
  });
  hydrateClientSettings(true);
  return values;
}

afterEach(() => vi.unstubAllGlobals());

it("preserves an older microphone choice and falls back when the device is disconnected", () => {
  hydrate({ voiceMicrophone: "yeti", language: "fr" });
  const settings = appAtomRegistry.get(clientSettingsAtom);
  expect(settings.language).toBe("fr");
  expect(settings.voiceMicrophones).toEqual([
    { kind: "device", deviceId: "yeti", label: "" },
    { kind: "default" },
  ]);
  expect(
    preferredMicrophoneId(settings.voiceMicrophones, [{ deviceId: "yeti", label: "Yeti" }]),
  ).toBe("yeti");
  expect(
    preferredMicrophoneId(settings.voiceMicrophones, [{ deviceId: "mic", label: "Other" }]),
  ).toBe("");
});

it("keeps the modern order and removes the legacy input on the next save", () => {
  const values = hydrate({
    voiceMicrophone: "yeti",
    voiceMicrophones: [{ kind: "default" }],
  });
  expect(appAtomRegistry.get(clientSettingsAtom).voiceMicrophones).toEqual([{ kind: "default" }]);
  updateClientSettings((settings) => ({ ...settings, voiceMicrophones: [] }));
  expect(JSON.parse(values.get("tabs:client-settings:v1")!)).not.toHaveProperty("voiceMicrophone");
  hydrateClientSettings(true);
  expect(appAtomRegistry.get(clientSettingsAtom).voiceMicrophones).toEqual([]);
});

it.each(["", "default", "communications", 123])("ignores legacy input %s", (voiceMicrophone) => {
  hydrate({ voiceMicrophone, language: "ja" });
  expect(appAtomRegistry.get(clientSettingsAtom)).toMatchObject({
    language: "ja",
    voiceMicrophones: [],
  });
});

import { afterEach, describe, expect, it } from "vitest";
import {
  claimsMachineMention,
  registerMachineMentions,
  resolveMentionAtSend,
} from "./mentionRegistry";

let release: (() => void) | null = null;
afterEach(() => release?.());

describe("machine mention registry", () => {
  it("claims nothing and resolves nothing until a picker is usable", () => {
    expect(claimsMachineMention("stu")).toBe(false);
    expect(resolveMentionAtSend("fix it @studio")).toBeNull();
  });

  it("claims machine-name prefixes and resolves a trailing mention while registered", () => {
    release = registerMachineMentions({
      names: ["studio"],
      resolve: (text) =>
        text.endsWith("@studio")
          ? { text: text.slice(0, -"@studio".length).trimEnd(), target: null, warning: null }
          : null,
    });
    expect(claimsMachineMention("stu")).toBe(true);
    expect(claimsMachineMention("src")).toBe(false);
    expect(resolveMentionAtSend("fix it @studio")?.text).toBe("fix it");
    release();
    release = null;
    expect(claimsMachineMention("stu")).toBe(false);
  });

  it("only the latest registration is released by its own cleanup", () => {
    const first = registerMachineMentions({ names: ["a"], resolve: () => null });
    const second = registerMachineMentions({ names: ["b"], resolve: () => null });
    first();
    expect(claimsMachineMention("b")).toBe(true);
    release = second;
  });
});
